import { COLORS, choiceKey, getNotionColors, setNotionColors, type Color, type NotionColors } from '../lib/choices';
import { db } from '../lib/db';
import type { Item } from '../lib/schema';
import { explain, getConfig, NotionError, notionFetch, pause, type NotionConfig } from './notion';
import { agree, behind, differs, edited, FIELDS, ITEM_ID, LATE_MS, merge, older, PROPERTIES, readPage, toCells, toProperties, typeOf, type Page, type Row, type Sent } from './rows';

// Two-way sync with one Notion database. One pass: check the columns, send deletes, read what changed, send local edits.

const OVERLAP_MS = 2 * 60_000; // Notion rounds edit times to the minute, and its index can be a little behind
const LIST_EVERY_MS = 5 * 60_000;
const PENDING = 'pendingSync';

/** Per database, in extension storage. */
export interface SyncState {
  /** Per column its id in Notion. Another id is another, new column. */
  cols: Record<string, string>;
  /** The missing columns were added for this many known columns. Done once, so that a column someone removes is not forced back. */
  added?: number;
  /** Columns that are gone, renamed or of another type. */
  missing: string[];
  /** The latest edit time read. */
  cursor?: string;
  /** Last start, start of the last look for trashed rows, last success. */
  tried?: number;
  listed?: number;
  at?: string;
  error?: string;
  failed: { id: string; name: string; error: string }[];
  /** Names of lines that have more than one row in Notion. */
  double?: string[];
}
export const STATE = 'notionSync:';
export const getState = async (ds: string): Promise<SyncState> => ({ cols: {}, missing: [], failed: [], ...((await browser.storage.local.get(STATE + ds))[STATE + ds] as object | undefined) });
const setState = (ds: string, st: SyncState) => browser.storage.local.set({ [STATE + ds]: st });
/** After connecting: read everything again. */
export const startOver = async (ds: string) => setState(ds, { cols: (await getState(ds)).cols, missing: [], failed: [] });

// ---- The queue: lines changed here. It matters only until a line has a stored copy; after that the copy shows what was edited.

// Storage has no atomic update, so changes to the queue run one after another.
let lock: Promise<unknown> = Promise.resolve();
function pending(change?: (ids: string[]) => string[]): Promise<string[]> {
  const run = lock.then(async () => {
    const ids = ((await browser.storage.local.get(PENDING))[PENDING] ?? []) as string[];
    if (!change) return ids;
    const next = [...new Set(change(ids))];
    await browser.storage.local.set({ [PENDING]: next });
    return next;
  });
  lock = run.catch(() => {});
  return run;
}

// ---- Rows being made: from before the request until the row is known here, also over a stopped worker. Only a pass writes this.

export const CREATING = 'notionCreating:';
const ALARM = 'notion';
const creatingKey = (ds: string, id: string) => CREATING + ds + ':' + id;
const creating = async (ds: string, id: string) => (await browser.storage.local.get(creatingKey(ds, id)))[creatingKey(ds, id)] as Sent | undefined;
/** Without the two long texts: nobody edits them here, and storage is small. */
async function setCreating(ds: string, id: string, { Description, Specs, ...keys }: Record<string, string>) {
  await browser.storage.local.set({ [creatingKey(ds, id)]: { at: new Date().toISOString(), keys } satisfies Sent });
  // Rings once, when the row can be made again, also with every list closed. The next line moves it on.
  await browser.alarms.create(ALARM, { delayInMinutes: LATE_MS / 60_000 + 0.5 });
}
const madeOrGone = (ds: string, id: string) => browser.storage.local.remove(creatingKey(ds, id));
/** What was sent can still appear. */
const maybeMade = (s: Sent | undefined) => !!s && Math.abs(Date.now() - Date.parse(s.at)) < LATE_MS;

/** Ids whose current state is not in this database yet, deletes included. */
export async function waiting(ds: string): Promise<string[]> {
  const [items, rows, deleted] = await Promise.all([db.items.toArray(), db.rows.where('ds').equals(ds).toArray(), db.deleted.where('ds').equals(ds).toArray()]);
  const known = new Map(rows.map((r) => [r.id, r]));
  return [...items.filter((it) => { const r = known.get(it.id); return !r || edited(it, r).length; }).map((it) => it.id), ...deleted.map((d) => d.id)];
}

// ---- One pass

interface Pass {
  ds: string;
  st: SyncState;
  startedAt: string;
  title: string;
  /** Columns that can be written. */
  usable: Set<string>;
  readAll: boolean;
  /** Trashed by this pass. An answer from before that must not bring them back. */
  gone: Set<string>;
  failed: Map<string, { id: string; name: string; error: string }>;
  api(method: string, path: string, body?: unknown): Promise<any>;
}
/** Disconnected, or another database chosen: this pass has nothing more to do. */
class Changed extends Error {}

/** One bad row or item must not stop the others. */
async function each(p: Pass, id: string, name: string, fn: () => Promise<unknown>) {
  try { await fn(); } catch (e) {
    if (e instanceof Changed || (e instanceof NotionError && (e.stop || e.code === 'in_trash'))) throw e;
    p.failed.set(id, { id, name, error: explain(e) });
  }
}

async function checkColumns(p: Pass) {
  const path = `/data_sources/${p.ds}`;
  let source = await p.api('GET', path);
  if (source.in_trash) throw new NotionError(404, 'in_trash', '');
  const total = Object.keys(PROPERTIES).length;
  if (p.st.added !== total) {
    const absent = Object.entries(PROPERTIES).filter(([c]) => !source.properties[c]);
    if (absent.length) {
      await p.api('PATCH', path, { properties: Object.fromEntries(absent) });
      source = await p.api('GET', path);
    }
    p.st.added = total;
    await setState(p.ds, p.st);
  }
  const have = source.properties as Record<string, any>;
  if (have[ITEM_ID]?.type !== 'rich_text') throw new Error('The column "Item ID" is missing in Notion, so rows cannot be matched. Rename it back, or choose the database again in Settings.');
  p.title = Object.keys(have).find((k) => have[k].type === 'title') ?? 'Name';

  const columns = FIELDS.slice(1).map((f) => f.column);
  const ok = columns.filter((c) => have[c]?.type === typeOf(PROPERTIES[c]!));
  p.usable = new Set([FIELDS[0]!.column, ...ok]);
  const wasMissing = p.st.missing;
  p.st.missing = columns.filter((c) => !p.usable.has(c));
  // A column that was deleted and added again is empty. Without this, its empty cells would clear the values on every computer.
  const replaced = ok.filter((c) => p.st.cols[c] && p.st.cols[c] !== have[c].id);
  // The same after its type was changed and changed back: Notion can lose the values. "mine" stays, it shows what was edited here meanwhile.
  const back = ok.filter((c) => wasMissing.includes(c));
  if (replaced.length || back.length) await db.rows.where('ds').equals(p.ds).modify((r: Row) => {
    for (const c of [...back, ...replaced]) delete r.sent?.keys[c];
    for (const c of back) delete r.seen[c];
    for (const c of replaced) { delete r.seen[c]; delete r.mine[c]; }
  });
  p.readAll = !p.st.cursor || back.length > 0 || ok.some((c) => p.st.cols[c] !== have[c].id);
  if (p.readAll) delete p.st.cursor; // also when this pass is cut off
  for (const c of ok) p.st.cols[c] = have[c].id;
  await setState(p.ds, p.st);

  const colors = (c: string): Record<string, Color> => Object.fromEntries((have[c]?.[have[c].type]?.options ?? [])
    .filter((o: any) => COLORS.includes(o?.color)).map((o: any) => [choiceKey(String(o.name)), o.color]));
  const next: NotionColors = { tags: colors('Tags'), projects: colors('Project') };
  if (JSON.stringify(next) !== JSON.stringify(await getNotionColors())) await setNotionColors(next);
}

async function* query(p: Pass, body: object, params = '') {
  let cursor: string | undefined;
  do {
    // archived rows are still rows of the list; trashed rows are never in a query
    const r = await p.api('POST', `/data_sources/${p.ds}/query${params}`, { archive_status: 'all', page_size: 100, ...body, ...(cursor && { start_cursor: cursor }) });
    yield { pages: (r.results as any[]).filter((x) => x.object !== 'data_source'), complete: r.request_status?.type !== 'incomplete' };
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor);
}

/** The rows of one item, the one to use first. */
async function find(p: Pass, id: string): Promise<Page[]> {
  const out: Page[] = [];
  for await (const { pages } of query(p, { filter: { property: ITEM_ID, rich_text: { equals: id } } })) out.push(...pages.map((x) => readPage(x, p.title)));
  return out.filter((x) => x.itemId === id && !x.trashed).sort((a, b) => (older(a, b) ? -1 : 1));
}
const getPage = async (p: Pass, id: string) => readPage(await p.api('GET', '/pages/' + id), p.title);

/** Store what a row holds now. The item is read inside the transaction, so an edit made while Notion answered is seen. sent: the keys of what was just written to it. */
async function apply(p: Pass, page: Page, { force = false, sent }: { force?: boolean; sent?: Record<string, string> } = {}) {
  const queued = await pending(), made = await creating(p.ds, page.itemId);
  const stored = await db.transaction('rw', db.items, db.rows, db.deleted, async () => {
    const at: [string, string] = [p.ds, page.itemId];
    const old = await db.rows.get(at);
    if (await db.deleted.get(at)) {
      // Deleted while its row was being made: sendDeletes needs the page, a search may not show it yet.
      if (!old && sent) await db.rows.put({ ds: p.ds, id: page.itemId, pageId: page.id, created: page.created, edited: page.edited, seen: {}, mine: {} });
      return;
    }
    if (old && old.pageId !== page.id && !force && !older(page, { created: old.created, id: old.pageId })) return;
    if (old && old.pageId === page.id && page.edited < old.edited) return; // an old answer
    const item = await db.items.get(page.itemId);
    const fresh: Row = { ds: p.ds, id: page.itemId, pageId: page.id, created: page.created, edited: page.edited, seen: {}, mine: {} };
    // made: our own row, whose answer was lost. What differs from what was sent was changed since, here or there.
    const base = sent ? agree(old ?? fresh, page, sent) : made ? { ...fresh, sent: made } : old;
    const changedHere = item && (queued.includes(item.id) || item.updatedAt >= p.startedAt);
    const next = merge(item, base, page, p.ds, changedHere ? (item.updatedAt.slice(0, 16) >= page.edited.slice(0, 16) ? 'newer' : 'older') : undefined);
    // Written only when something changed: every write redraws the open lists.
    if (next.item !== item) await db.items.put(next.item);
    if (JSON.stringify(next.row) !== JSON.stringify(old)) await db.rows.put(next.row);
    return true;
  });
  if (made && stored) await madeOrGone(p.ds, page.itemId);
}

async function readChanges(p: Pass) {
  const since = !p.readAll && p.st.cursor;
  let last = p.st.cursor ?? '';
  const filter = since && { filter: { timestamp: 'last_edited_time', last_edited_time: { on_or_after: new Date(Date.parse(since) - OVERLAP_MS).toISOString() } } };
  // Oldest edit first: a row edited while reading moves to the end and is read again, instead of being skipped.
  for await (const { pages } of query(p, { sorts: [{ timestamp: 'last_edited_time', direction: 'ascending' }], ...filter })) {
    for (const raw of pages) {
      let page = readPage(raw, p.title);
      if (page.edited > last) last = page.edited;
      if (!page.itemId.trim() || page.trashed) continue;
      await each(p, page.itemId, String(page.cells.Name ?? ''), async () => {
        const row = await db.rows.get([p.ds, page.itemId]);
        // The same minute but other values: a newer edit, or an answer from before our own. The page itself knows.
        if (p.gone.has(page.id) || (row?.pageId === page.id && page.edited === row.edited && differs(row, page))) page = await getPage(p, page.id);
        if (!page.trashed) await apply(p, page);
      });
    }
  }
  p.st.cursor = last || undefined;
}

const PARENTS: Record<string, string> = { database_id: '/databases/', page_id: '/pages/', block_id: '/blocks/', data_source_id: '/data_sources/' };
/** False when the database, or something it is in, is in the trash: its rows may then count as trashed too, and nobody deleted those. */
async function databaseInUse(p: Pass): Promise<boolean> {
  let at = await p.api('GET', `/data_sources/${p.ds}`);
  for (let i = 0; i < 20; i++) {
    if (at.in_trash) return false;
    const type = at.parent?.type;
    if (type === 'workspace') return true;
    if (!PARENTS[type]) break;
    try { at = await p.api('GET', PARENTS[type] + at.parent[type]); } catch (e) {
      if (e instanceof NotionError && [403, 404].includes(e.status)) break; // not shared with the key
      throw e;
    }
  }
  // What it is in cannot be seen up to the top. Another row that is not in the trash shows that the database is not either.
  for await (const { pages } of query(p, { page_size: 1 })) return !!pages[0] && !(await getPage(p, pages[0].id)).trashed;
  return false;
}

/** Someone trashed this row in Notion, or deleted the line on another computer. */
async function removeTrashed(p: Pass, id: string) {
  const [other] = await find(p, id);
  if (other) return apply(p, other, { force: true });
  if (!(await databaseInUse(p))) throw new NotionError(404, 'in_trash', '');
  await db.transaction('rw', db.items, db.rows, async () => {
    await db.items.delete(id);
    await db.rows.delete([p.ds, id]);
  });
}

/** A query never returns trashed rows. So list the rows there are, and ask for each one that is missing. */
async function lookForTrashed(p: Pass) {
  const listed = new Set<string>(), ids = new Set<string>(), double = new Set<string>();
  let all = true;
  for await (const { pages, complete } of query(p, { sorts: [{ timestamp: 'created_time', direction: 'ascending' }] }, '?filter_properties=' + encodeURIComponent(ITEM_ID))) {
    all &&= complete;
    for (const raw of pages) {
      listed.add(raw.id);
      const { itemId: id, created, edited: at } = readPage(raw, p.title);
      if (!id.trim() || (await db.deleted.get([p.ds, id]))) continue;
      if (ids.has(id)) double.add(id);
      ids.add(id);
      const row = await db.rows.get([p.ds, id]);
      // Taken when it is unknown here: restored from the trash, or removed here while Notion was not connected. Its edit time can be old.
      // Or edited later than known here: missed by the read before, because of a slow index or an error.
      if (row && (row.pageId === raw.id ? at <= row.edited && (await db.items.get(id)) : !older({ created, id: raw.id }, { created: row.created, id: row.pageId }))) continue;
      await each(p, id, '', async () => { const page = await getPage(p, raw.id); if (!page.trashed) await apply(p, page); });
    }
  }
  p.st.double = (await db.items.bulkGet([...double])).filter((it) => !!it).map((it) => it.name);
  // ponytail: above 10,000 rows Notion cuts the list off, and trashed rows are then not noticed.
  if (all) {
    for (const row of await db.rows.where('ds').equals(p.ds).toArray()) {
      const item = listed.has(row.pageId) ? undefined : await db.items.get(row.id);
      if (!item) continue;
      await each(p, row.id, item.name, async () => {
        const page = await getPage(p, row.pageId).catch((e) => { if (e instanceof NotionError && [403, 404].includes(e.status)) return null; throw e; });
        if (page?.trashed) await removeTrashed(p, row.id);
      });
    }
  }
}

const MAX_SENDS = 5;

/** After a refused write: the page, when it is in the trash. Any other reason is thrown again, or the change would be lost in silence. */
async function trashedAfter(p: Pass, id: string, e: unknown): Promise<Page> {
  if (e instanceof NotionError && e.status === 400) {
    const page = await getPage(p, id);
    if (page.trashed) return page;
  }
  throw e;
}

/** Again only after looking: the first request may have been saved, and the row restored since. */
async function trash(p: Pass, id: string) {
  for (let attempt = 1; ; attempt++) {
    try { return await p.api('PATCH', '/pages/' + id, { in_trash: true }); } catch (e) {
      if (!(e instanceof NotionError)) throw e;
      if (e.status === 404) return;
      if (!(e.busy || e.unsure) || attempt >= MAX_SENDS) return trashedAfter(p, id, e);
      await pause(e, attempt);
      if ((await getPage(p, id)).trashed) return;
    }
  }
}

async function sendDeletes(p: Pass) {
  for (const { id } of await db.deleted.where('ds').equals(p.ds).toArray()) {
    await each(p, id, 'a deleted item', async () => {
      if (!(await db.items.get(id))) { // else: an import brought it back
        const row = await db.rows.get([p.ds, id]);
        const pages = new Set([...(row ? [row.pageId] : []), ...(await find(p, id)).map((x) => x.id)]);
        for (const page of pages) {
          await trash(p, page);
          p.gone.add(page);
        }
        // Its row may still appear, and would bring the line back: keep the delete until then.
        if (!pages.size && maybeMade(await creating(p.ds, id))) return;
        await madeOrGone(p.ds, id);
      }
      await db.transaction('rw', db.rows, db.deleted, async () => {
        await db.rows.delete([p.ds, id]);
        await db.deleted.delete([p.ds, id]);
      });
    });
  }
}

/** The caller has just looked for a row and found none. */
async function create(p: Pass, id: string) {
  // Made before with an unknown outcome: the row can still appear. The line stays queued, and every pass looks for it.
  if (maybeMade(await creating(p.ds, id))) return;
  const item = await db.items.get(id);
  if (!item) return;
  const { [ITEM_ID]: itemId } = toProperties(item);
  const { properties, keys } = toCells(item, p.usable, p.title);
  await setCreating(p.ds, id, keys);
  try {
    const page = await p.api('POST', '/pages', { parent: { type: 'data_source_id', data_source_id: p.ds }, properties: { [ITEM_ID]: itemId, ...properties } });
    await apply(p, readPage(page, p.title), { force: true, sent: keys });
  } catch (e) {
    if (!(e instanceof NotionError)) throw e;
    if (!e.unsure) { await madeOrGone(p.ds, id); throw e; }
    // Look once, but never create again now: Notion can still be busy with the first one.
    await pause(e, 2);
    const found = e.made ? await getPage(p, e.made) : (await find(p, id))[0];
    if (!found) throw e;
    await apply(p, found, { force: true });
  }
}

async function sendItem(p: Pass, id: string) {
  const at: [string, string] = [p.ds, id];
  // Each attempt reads the row again: what others changed meanwhile must not be overwritten.
  for (let attempt = 1; ; attempt++) {
    const known = await db.rows.get(at);
    // A row that is gone for good (404) but edited here is wanted: it gets a new row.
    let page = known && (await getPage(p, known.pageId).catch((e) => { if (e instanceof NotionError && e.status === 404) return undefined; throw e; }));
    if (page?.trashed) return removeTrashed(p, id);
    // Its Item ID was changed by hand, or it was moved to another database: no longer the row of this line.
    if (page && (page.itemId !== id || (page.ds && page.ds !== p.ds))) page = undefined;
    page ??= (await find(p, id))[0];
    if (!page) return create(p, id);
    await apply(p, page, { force: true }); // first what others changed
    const [item, row] = [await db.items.get(id), await db.rows.get(at)];
    if (!item || !row) return;
    const columns = edited(item, row).filter((c) => p.usable.has(c));
    if (!columns.length) return;
    const { properties, keys } = toCells(item, columns, p.title);
    const { id: pageId } = page;
    // Stored first: when the answer is lost or the worker stopped, the next read can tell our own change from someone else's.
    await db.rows.update(at, { sent: { at: new Date().toISOString(), keys: { ...(maybeMade(row.sent) && row.sent!.keys), ...keys } } });
    let after: Page;
    try { after = readPage(await p.api('PATCH', '/pages/' + pageId, { properties }), p.title); } catch (e) {
      if (!(e instanceof NotionError)) throw e;
      if (!e.unsure && !e.busy) await db.rows.update(at, { sent: row.sent }); // refused: nothing was saved
      // The same, but "sent" still tells who changed a value first. Not when an earlier try can have saved the status.
      if (e.busy && (!row.sent?.keys.Status || row.sent.refused)) await db.rows.update(at, { 'sent.refused': true });
      if ((e.busy || e.unsure) && attempt < MAX_SENDS) { await pause(e, attempt); continue; }
      after = await trashedAfter(p, pageId, e);
    }
    if (after.trashed) return removeTrashed(p, id);
    return apply(p, after, { force: true, sent: keys });
  }
}

async function sendEdits(p: Pass) {
  for (const id of (await db.items.toCollection().primaryKeys()) as string[]) {
    const [item, row] = [await db.items.get(id), await db.rows.get([p.ds, id])]; // read now, not at the start: a long run must not send old values
    if (item && (!row || [...edited(item, row), ...behind(item, row)].some((c) => p.usable.has(c)))) await each(p, id, item.name, () => sendItem(p, id));
    // Taken back, and too old to appear in Notion any more: it must not be mistaken for a later edit.
    else if (row?.sent && !maybeMade(row.sent) && !p.failed.has(id)) await db.rows.update([p.ds, id], { sent: undefined });
  }
}

async function pass(full: boolean): Promise<void> {
  const cfg = await getConfig();
  if (!cfg?.token || !cfg.dataSourceId) return; // everything stays queued
  const { token, dataSourceId: ds } = cfg as Required<NotionConfig>;
  const same = async () => { const c = await getConfig(); if (c?.token !== token || c.dataSourceId !== ds) throw new Changed(); };
  const st = await getState(ds);
  st.tried = Date.now();
  await setState(ds, st);
  const p: Pass = {
    ds, st, startedAt: new Date().toISOString(), title: 'Name', usable: new Set(), readAll: false, gone: new Set(), failed: new Map(),
    async api(...args) { await same(); const r = await notionFetch(token, ...args); await same(); return r; },
  };
  try {
    await checkColumns(p);
    await sendDeletes(p);
    reading = true;
    const from = Date.now();
    await readChanges(p);
    await setState(ds, st);
    if (full || !st.listed || Date.now() - st.listed > LIST_EVERY_MS) {
      await lookForTrashed(p);
      st.listed = from; // what changed since then can be missing from it
    }
    await sendEdits(p);
    const left = new Set(await waiting(ds));
    await pending((ids) => ids.filter((id) => left.has(id)));
    st.at = new Date().toISOString();
    delete st.error;
  } catch (e) {
    if (e instanceof Changed) return;
    st.error = explain(e);
  }
  st.failed = [...p.failed.values()];
  await setState(ds, st);
}

// ---- One pass at a time

export interface SyncRequest {
  /** Lines that were changed here. */
  ids?: string[];
  /** Also look for rows trashed in Notion. */
  full?: boolean;
  /** Do nothing when this was done less than so many ms ago, or is being done: two open lists must not double the traffic. With full it is put off instead. */
  maxAge?: number;
}
export interface SyncReport { synced: number; waiting: number; error?: string }

let running: Promise<void> | undefined, runningFull = false;
let next: Promise<void> | undefined, nextFull = false;
/** The running pass has begun to read: it can miss what changes from now on. */
let reading = false;
let later: Promise<void> | undefined, askedAt = 0;

/** Someone opened a list just after a look for trashed rows. Without another look, a line deleted since would stay for LIST_EVERY_MS.
 *  All who ask meanwhile share one. The worker is not stopped before: their messages are still open, and Chrome waits 30 s. */
function lookLater(ds: string, ms: number) {
  askedAt = Date.now();
  return later ??= new Promise((r) => setTimeout(r, ms)).then(async () => {
    later = undefined;
    if (((await getState(ds)).listed ?? 0) <= askedAt) await start({ full: true });
  });
}

async function start({ ids = [], full = false, maxAge = 0 }: SyncRequest) {
  // Stored before waiting for the running pass, so the ids survive the worker being stopped.
  if (ids.length) await pending((p) => [...p, ...ids]);
  if (maxAge) {
    const ds = (await getConfig())?.dataSourceId;
    if (!ds) return;
    if (running && (runningFull || !full)) return full && reading ? lookLater(ds, maxAge) : running;
    const st = await getState(ds), age = Date.now() - ((full ? st.listed : st.tried) ?? 0);
    if (age >= 0 && age < maxAge) return full ? lookLater(ds, maxAge - age) : undefined;
  }
  nextFull ||= full;
  // A pass that could not even start (extension storage refused) must not block all the ones after it.
  next ??= (running ?? Promise.resolve()).catch(() => {}).then(() => {
    next = undefined;
    runningFull = nextFull;
    nextFull = false;
    running = pass(runningFull).finally(() => { running = undefined; reading = false; });
    return running;
  });
  return next;
}

export async function requestSync(req: SyncRequest = {}): Promise<SyncReport | null> {
  await start(req);
  const ds = (await getConfig())?.dataSourceId;
  if (!ds) return null;
  const left = await waiting(ds), { error } = await getState(ds);
  const items = (await db.items.toCollection().primaryKeys()) as string[];
  return { synced: items.filter((id) => !left.includes(id)).length, waiting: left.length, error };
}

/** The alarm: only for new lines without a clear answer. A line Notion refuses has had its answer: trying it here would set the alarm again, without end. */
export async function syncWaiting() {
  const ds = (await getConfig())?.dataSourceId;
  if (!ds) return;
  const unsure = (await waiting(ds)).map((id) => creatingKey(ds, id));
  if (unsure.length && Object.keys(await browser.storage.local.get(unsure)).length) await requestSync();
}
export const watchWaiting = () => browser.alarms.onAlarm.addListener((a) => { if (a.name === ALARM) syncWaiting().catch((e) => console.error('OpenCart: sync', e)); });
