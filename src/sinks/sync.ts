import { COLORS, choiceKey, getNotionColors, setNotionColors, type Color, type NotionColors } from '../lib/choices';
import { dbOf, KEEP_MS, REMOVED, type OpenCartDB } from '../lib/db';
import { getList, getLists, known, listKey, MAIN, removedLists, type List, type ListId } from '../lib/lists';
import type { Item } from '../lib/schema';
import { explain, getConfig, getStop, lastKey, leftBy, nameOf, noteDatabaseName, NotionError, notionFetch, pause, settleClash, type Last, type NotionConfig, type Stop } from './notion';
import { agree, behind, differs, edited, FIELDS, ITEM_ID, LATE_MS, merge, older, PROPERTIES, readPage, toCells, toProperties, typeOf, type Page, type Row, type Sent } from './rows';

// Two-way sync of a list with its Notion database. One pass: check the columns, send deletes, read what changed, send local edits.
// Each list has its own passes, queue and key. A pass holds the database, key and Notion database of one list from beginning to end.

const OVERLAP_MS = 2 * 60_000; // Notion rounds edit times to the minute, and its index can be a little behind
const LIST_EVERY_MS = 5 * 60_000;
/** How often a list that nobody looks at is tried again while it has changes to send. */
const OTHERS_EVERY_MS = 5 * 60_000;

/** Per Notion database, in extension storage. */
export interface SyncState {
  /** The list that was last synced with it. Missing: the first one. */
  list?: ListId;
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
export async function startOver(list: ListId, ds: string) {
  await known(list);
  // What was deleted while this list wrongly used the database of another one must not go to the trash there.
  if ((await getStop(list))?.ds === ds) await dbOf(list).deleted.where('ds').equals(ds).delete();
  await setState(ds, { ...(list !== MAIN && { list }), cols: (await getState(ds)).cols, missing: [], failed: [] });
}

// ---- The queue: lines changed here. It matters only until a line has a stored copy; after that the copy shows what was edited.

// Storage has no atomic update, so changes to the queue of a list run one after another.
const locks = new Map<ListId, Promise<unknown>>();
function pending(list: ListId, change?: (ids: string[]) => string[]): Promise<string[]> {
  const key = listKey('pendingSync', list);
  const run = (locks.get(list) ?? Promise.resolve()).then(async () => {
    const ids = ((await browser.storage.local.get(key))[key] ?? []) as string[];
    if (!change) return ids;
    if (!(await getList(list))) { await browser.storage.local.remove(key); return []; } // removed
    const next = [...new Set(change(ids))];
    await browser.storage.local.set({ [key]: next });
    return next;
  });
  locks.set(list, run.catch(() => {}));
  return run;
}

/** Changed here. Stored, so it holds until these lines are in Notion, also over failed syncs and a stopped worker. */
export const queue = (list: ListId, ids: string[]) => pending(list, (p) => [...p, ...ids]);

// ---- Rows being made: from before the request until the row is known here, also over a stopped worker. Only a pass writes this.

export const CREATING = 'notionCreating:';
const ALARM = 'notion';
const creatingKey = (ds: string, id: string) => CREATING + ds + ':' + id;
const creating = async (ds: string, id: string) => (await browser.storage.local.get(creatingKey(ds, id)))[creatingKey(ds, id)] as Sent | undefined;
/** Without the two long texts: nobody edits them here, and storage is small. */
async function setCreating(ds: string, id: string, { Description, Specs, ...keys }: Record<string, string>) {
  await browser.storage.local.set({ [creatingKey(ds, id)]: { at: new Date().toISOString(), keys } satisfies Sent });
  // Rings once, when the row can be made again, also with every list closed. The next line, of whichever list, moves it on.
  await browser.alarms.create(ALARM, { delayInMinutes: LATE_MS / 60_000 + 0.5 });
}
const madeOrGone = (ds: string, id: string) => browser.storage.local.remove(creatingKey(ds, id));
/** What was sent can still appear. */
const maybeMade = (s: Sent | undefined) => !!s && Math.abs(Date.now() - Date.parse(s.at)) < LATE_MS;

/** Ids of this list whose current state is not in this Notion database yet, deletes included. */
export async function waiting(list: ListId, ds: string): Promise<string[]> {
  const db = dbOf(list);
  const [items, rows, deleted] = await Promise.all([db.items.toArray(), db.rows.where('ds').equals(ds).toArray(), db.deleted.where('ds').equals(ds).toArray()]);
  const known = new Map(rows.map((r) => [r.id, r]));
  return [...items.filter((it) => { const r = known.get(it.id); return !r || r.trashed || edited(it, r).length; }).map((it) => it.id), ...deleted.map((d) => d.id)];
}

/** The database this list was with last. What was synced after OpenCart stored that is newer: 1.6.1 stores only the sync. */
export async function lastWith(list: ListId): Promise<Last | undefined> {
  const all = await browser.storage.local.get(null);
  const synced = Object.entries(all).filter(([k, st]) => k.startsWith(STATE) && (st as SyncState).tried && ((st as SyncState).list ?? MAIN) === list)
    .map(([k, st]) => ({ ds: k.slice(STATE.length), at: (st as SyncState).tried! }));
  const stored = all[lastKey(list)] as Last | undefined;
  return [...(stored ? [stored] : []), ...synced].reduce<Last | undefined>((a, b) => (a && a.at >= b.at ? a : b), undefined);
}

/** Another list of this computer whose content can be in this data source: it was the last to use it, or was connected to it before it went elsewhere. */
export async function usedBy(list: ListId, ds: string): Promise<List | undefined> {
  const left = await leftBy(list, ds), st = (await browser.storage.local.get(STATE + ds))[STATE + ds] as SyncState | undefined, id = st?.list ?? MAIN;
  return left ?? (st && id !== list ? getList(id) : undefined);
}

/** How many lines of this list are new or changed for this data source, although the list belongs to another one or another list used it last.
 *  0: nothing to ask.
 *  ds: undefined for a database that is still to be made. made: OpenCart made it for this list, so nobody else has anything in it. */
export async function fromElsewhere(list: ListId, ds?: string, made = !ds): Promise<number> {
  const db = dbOf(list), stop = await getStop(list), now = (await getConfig(list))?.dataSourceId;
  if (now && now === ds) return 0; // only set up again
  const ids = (await db.items.toCollection().primaryKeys()) as string[];
  if (stop && stop.ds === ds) return ids.length; // the database of another list: rows there prove nothing
  const last = await lastWith(list);
  const other = !!ds && !!(await leftBy(list, ds));
  if (!stop && !other && ds && last?.ds === ds && !last.taken) return 0; // back to its own
  const all = new Set(ids);
  // Never connected. A person with one list expects its items to go there. With several, or after one was removed, this one can be the private one.
  const several = !made && ((await getLists()).length > 1 || (await removedLists()).length > 0);
  if (!several && !stop && !now && !last && !(ds && (await usedBy(list, ds))) && !(await db.rows.filter((r) => r.ds !== ds && all.has(r.id)).count())) return 0;
  return ds ? (await waiting(list, ds)).filter((id) => all.has(id)).length : ids.length; // waiting deletes copy nothing
}

// ---- One pass

interface Pass {
  list: ListId;
  db: OpenCartDB;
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
  await noteDatabaseName(p.list, p.ds, nameOf(source)); // it can be renamed in Notion, and this answer has the name anyway
  const total = Object.keys(PROPERTIES).length + 1; // + "Aliases", known until 1.7.0: with a lower number a column that someone removed would come back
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
  if (have[ITEM_ID]?.type !== 'rich_text') throw new Error('The column "Item ID" is missing in Notion, so rows cannot be matched. Rename it back, or click Add missing columns in Settings.');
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
  if (replaced.length || back.length) await p.db.rows.where('ds').equals(p.ds).modify((r: Row) => {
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
  if (JSON.stringify(next) !== JSON.stringify(await getNotionColors(p.list))) await setNotionColors(p.list, next);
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

/** What is known about the row of an item. For a line that was deleted here it is kept a while for Undo, and says nothing about a row that appears now. */
const rowOf = async (p: Pass, id: string) => { const r = await p.db.rows.get([p.ds, id]); return r?.trashed && !(await p.db.items.get(id)) ? undefined : r; };

const freshRow = (p: Pass, page: Page): Row => ({ ds: p.ds, id: page.itemId, pageId: page.id, created: page.created, edited: page.edited, seen: {}, mine: {} });
/** Our own row, whose answer was lost. What differs from what was sent was changed since, here or there. */
function ownRow(p: Pass, page: Page, made: Sent): Row {
  const row = freshRow(p, page), { Status, ...keys } = made.keys;
  // It was made as bought, so another status here was chosen knowing that. Not when the row was edited later: that "bought" can be someone else's.
  if (Status !== 'bought' || Math.abs(Date.parse(page.edited) - Date.parse(made.at)) > LATE_MS) return { ...row, sent: made };
  return { ...row, seen: { Status }, mine: { Status }, sent: { ...made, keys } };
}

/** Store what a row holds now. The item is read inside the transaction, so an edit made while Notion answered is seen. sent: the keys of what was just written to it.
 *  back: a line that OpenCart deleted comes back with it, in the same step in which its delete ends. */
async function apply(p: Pass, page: Page, { force = false, sent, back = false }: { force?: boolean; sent?: Record<string, string>; back?: boolean } = {}) {
  const queued = await pending(p.list), made = await creating(p.ds, page.itemId);
  const stored = await p.db.transaction('rw', p.db.items, p.db.rows, p.db.deleted, async () => {
    const at: [string, string] = [p.ds, page.itemId];
    const note = await p.db.deleted.get(at), used = back ? note?.used : undefined, old = await (used ? p.db.rows.get(at) : rowOf(p, page.itemId));
    if (note && !used) {
      // Deleted while its row was being made: sendDeletes needs the page, a search may not show it yet.
      if (sent && !(await p.db.rows.get(at))) await p.db.rows.put({ ds: p.ds, id: page.itemId, pageId: page.id, created: page.created, edited: page.edited, seen: {}, mine: {} });
      return;
    }
    if (old && old.pageId !== page.id && !force && !older(page, { created: old.created, id: old.pageId })) return;
    if (old && old.pageId === page.id && page.edited < old.edited) return; // an old answer
    const item = (await p.db.items.get(page.itemId)) ?? used;
    const base = sent ? agree(old ?? freshRow(p, page), page, sent) : made ? ownRow(p, page, made) : old;
    const changedHere = item && (queued.includes(item.id) || item.updatedAt >= p.startedAt);
    const next = merge(item, base, page, p.ds, changedHere ? (item.updatedAt.slice(0, 16) >= page.edited.slice(0, 16) ? 'newer' : 'older') : undefined);
    // Written only when something changed: every write redraws the open lists.
    if (next.item !== item) await p.db.items.put(next.item);
    if (JSON.stringify(next.row) !== JSON.stringify(old)) await p.db.rows.put(next.row);
    if (used) await p.db.deleted.delete(at);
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
        const row = await p.db.rows.get([p.ds, page.itemId]);
        // The same minute but other values: a newer edit, or an answer from before our own. The page itself knows.
        if (p.gone.has(page.id) || row?.trashed || (row?.pageId === page.id && page.edited === row.edited && differs(row, page))) page = await getPage(p, page.id);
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

/** A delete of this computer was taken back: the row comes out of the trash, with what others changed on it before. */
async function restore(p: Pass, id: string): Promise<Page | undefined> {
  const row = await rowOf(p, id);
  return row?.trashed ? untrash(p, row.pageId) : undefined;
}
async function untrash(p: Pass, id: string): Promise<Page> {
  const page = readPage(await p.api('PATCH', '/pages/' + id, { in_trash: false }), p.title);
  if (page.trashed) throw new NotionError(404, 'in_trash', ''); // with the database, or something around it
  return page;
}

/** Someone trashed this row in Notion, or deleted the line on another computer. */
async function removeTrashed(p: Pass, id: string) {
  const [other] = await find(p, id);
  if (other) return apply(p, other, { force: true });
  if (!(await databaseInUse(p))) throw new NotionError(404, 'in_trash', '');
  await p.db.transaction('rw', p.db.items, p.db.rows, async () => {
    await p.db.items.delete(id);
    await p.db.rows.delete([p.ds, id]);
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
      if (!id.trim() || (await p.db.deleted.get([p.ds, id]))) continue;
      if (ids.has(id)) double.add(id);
      ids.add(id);
      const row = await rowOf(p, id);
      // Taken when it is unknown here: restored from the trash, or removed here while Notion was not connected. Its edit time can be old.
      // Or edited later than known here: missed by the read before, because of a slow index or an error.
      if (row && (row.pageId === raw.id ? at <= row.edited && (await p.db.items.get(id)) : !older({ created, id: raw.id }, { created: row.created, id: row.pageId }))) continue;
      await each(p, id, '', async () => { const page = await getPage(p, raw.id); if (!page.trashed) await apply(p, page); });
    }
  }
  p.st.double = (await p.db.items.bulkGet([...double])).filter((it) => !!it).map((it) => it.name);
  // ponytail: above 10,000 rows Notion cuts the list off, and trashed rows are then not noticed.
  if (all) {
    for (const row of await p.db.rows.where('ds').equals(p.ds).toArray()) {
      const item = listed.has(row.pageId) ? undefined : await p.db.items.get(row.id);
      if (!item) continue;
      await each(p, row.id, item.name, async () => {
        const page = await getPage(p, row.pageId).catch((e) => { if (e instanceof NotionError && [403, 404].includes(e.status)) return null; throw e; });
        if (!page?.trashed) return;
        const back = await restore(p, row.id);
        await (back ? apply(p, back, { force: true }) : removeTrashed(p, row.id));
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

/** Again only after looking: the first request may have been saved, and the row restored since. Gives the page as it is in the trash, undefined when it is gone for good. */
async function trash(p: Pass, id: string): Promise<Page | undefined> {
  for (let attempt = 1; ; attempt++) {
    try { return readPage(await p.api('PATCH', '/pages/' + id, { in_trash: true }), p.title); } catch (e) {
      if (!(e instanceof NotionError)) throw e;
      if (e.status === 404) return;
      if (!(e.busy || e.unsure) || attempt >= MAX_SENDS) return trashedAfter(p, id, e);
      await pause(e, attempt);
      const page = await getPage(p, id);
      if (page.trashed) return page;
    }
  }
}

/** Whether someone else has marked a line as bought that OpenCart deleted by itself, and this computer did not know: what the sync would make of the line if it were still here. */
async function boughtMeanwhile(p: Pass, id: string, used: Item, page: Page | undefined): Promise<boolean> {
  if (page?.itemId !== id) return false;
  const made = await creating(p.ds, id);
  if (made?.keys.Status === 'bought') return false; // it was never anything else in Notion: that is our own
  return merge(used, made ? ownRow(p, page, made) : await p.db.rows.get([p.ds, id]), page, p.ds).item.status === 'bought';
}
/** "Bought" wins: the row stays, or comes out of the trash again, and the line comes back. */
const comeBack = async (p: Pass, page: Page) => apply(p, page.trashed ? await untrash(p, page.id) : page, { force: true, back: true });

async function sendDeletes(p: Pass) {
  const notes = await p.db.deleted.where('ds').equals(p.ds).toArray();
  // Nobody can take these back any more.
  if (notes.length) for (const r of await p.db.rows.where('ds').equals(p.ds).filter((r) => !!r.trashed && r.trashed < Date.now() - KEEP_MS).toArray()) if (!(await p.db.items.get(r.id))) await p.db.rows.delete([p.ds, r.id]);
  for (const { id } of notes) {
    await each(p, id, 'a deleted item', async () => {
      /** In the trash before this computer asked for it. Undo must not take back what someone else did. */
      let theirs = false;
      if (!(await p.db.items.get(id))) { // else: Undo or an import brought it back
        const row = await p.db.rows.get([p.ds, id]), found = (await find(p, id)).map((x) => x.id);
        if (row && !found.length && !row.trashed && !(await p.db.deleted.get([p.ds, id]))?.sent) {
          const page = await getPage(p, row.pageId).catch((e) => { if (e instanceof NotionError && e.status === 404) return undefined; throw e; });
          theirs = !!page?.trashed && (await databaseInUse(p)); // else it only looks so, because something around it is in the trash
        }
        const pages = new Set(theirs ? [] : [...(row ? [row.pageId] : []), ...found]);
        const used = (await p.db.deleted.get([p.ds, id]))?.used;
        // Asked for each page itself, because a search can be a little behind.
        if (used) for (const at of pages) {
          const page = await getPage(p, at).catch((e) => { if (e instanceof NotionError && e.status === 404) return undefined; throw e; });
          if (await boughtMeanwhile(p, id, used, page)) return comeBack(p, page!);
        }
        // Undo can come at any moment. With the note it takes away that the row was to go; once that was sent, the note stays and the item is there again.
        const goes = !pages.size || (await p.db.transaction('rw', p.db.items, p.db.deleted, async () => {
          const note = await p.db.deleted.get([p.ds, id]);
          if (!note || (await p.db.items.get(id))) return false;
          await p.db.deleted.put({ ...note, sent: true });
          return true;
        }));
        if (!goes) return;
        for (const page of pages) {
          const last = await trash(p, page);
          // Set between the look and the trash. "sent" is stored, so a pass that is cut off here is made good by the next look.
          if (used && (await boughtMeanwhile(p, id, used, last))) return comeBack(p, last!);
          p.gone.add(page);
        }
        // Its row may still appear, and would bring the line back: keep the delete until then.
        if (!pages.size && maybeMade(await creating(p.ds, id))) return;
        await madeOrGone(p.ds, id);
      }
      await p.db.transaction('rw', p.db.rows, p.db.deleted, async () => {
        const note = await p.db.deleted.get([p.ds, id]);
        if (!note) return; // undone since this pass began
        const kept = theirs && (await p.db.deleted.get([REMOVED, id]));
        if (kept) await p.db.deleted.put({ ...kept, undo: { ...kept.undo!, theirs: true } });
        if (note.sent) await p.db.rows.update([p.ds, id], { trashed: Date.now() });
        else await p.db.rows.delete([p.ds, id]);
        await p.db.deleted.delete([p.ds, id]);
      });
    });
  }
}

/** The caller has just looked for a row and found none. */
async function create(p: Pass, id: string) {
  // Made before with an unknown outcome: the row can still appear. The line stays queued, and every pass looks for it.
  if (maybeMade(await creating(p.ds, id))) return;
  const item = await p.db.items.get(id);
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
    const known = await p.db.rows.get(at);
    // A row that is gone for good (404) but edited here is wanted: it gets a new row.
    let page = known && (await getPage(p, known.pageId).catch((e) => { if (e instanceof NotionError && e.status === 404) return undefined; throw e; }));
    if (page?.trashed) {
      page = await restore(p, id);
      if (!page) return removeTrashed(p, id);
    }
    // Its Item ID was changed by hand, or it was moved to another database: no longer the row of this line.
    if (page && (page.itemId !== id || (page.ds && page.ds !== p.ds))) page = undefined;
    page ??= (await find(p, id))[0];
    if (!page) return create(p, id);
    await apply(p, page, { force: true }); // first what others changed
    const [item, row] = [await p.db.items.get(id), await p.db.rows.get(at)];
    if (!item || !row) return;
    const columns = edited(item, row).filter((c) => p.usable.has(c));
    if (!columns.length) return;
    const { properties, keys } = toCells(item, columns, p.title);
    const { id: pageId } = page;
    // Stored first: when the answer is lost or the worker stopped, the next read can tell our own change from someone else's.
    await p.db.rows.update(at, { sent: { at: new Date().toISOString(), keys: { ...(maybeMade(row.sent) && row.sent!.keys), ...keys } } });
    let after: Page;
    try { after = readPage(await p.api('PATCH', '/pages/' + pageId, { properties }), p.title); } catch (e) {
      if (!(e instanceof NotionError)) throw e;
      if (!e.unsure && !e.busy) await p.db.rows.update(at, { sent: row.sent }); // refused: nothing was saved
      // The same, but "sent" still tells who changed a value first. Not when an earlier try can have saved the status.
      if (e.busy && (!row.sent?.keys.Status || row.sent.refused)) await p.db.rows.update(at, { 'sent.refused': true });
      if ((e.busy || e.unsure) && attempt < MAX_SENDS) { await pause(e, attempt); continue; }
      after = await trashedAfter(p, pageId, e);
    }
    if (after.trashed) return removeTrashed(p, id);
    return apply(p, after, { force: true, sent: keys });
  }
}

async function sendEdits(p: Pass) {
  for (const id of (await p.db.items.toCollection().primaryKeys()) as string[]) {
    const [item, row] = [await p.db.items.get(id), await p.db.rows.get([p.ds, id])]; // read now, not at the start: a long run must not send old values
    if (item && (!row || row.trashed || [...edited(item, row), ...behind(item, row)].some((c) => p.usable.has(c)))) await each(p, id, item.name, () => sendItem(p, id));
    // Taken back, and too old to appear in Notion any more: it must not be mistaken for a later edit.
    else if (row?.sent && !maybeMade(row.sent) && !p.failed.has(id)) await p.db.rows.update([p.ds, id], { sent: undefined });
  }
}

/** reading: called when the pass begins to read. */
async function pass(list: ListId, full: boolean, reading: () => void): Promise<void> {
  await settleClash();
  const cfg = await getConfig(list);
  if (!cfg?.token || !cfg.dataSourceId) return; // everything stays queued
  const { token, dataSourceId: ds } = cfg as Required<NotionConfig>;
  const same = async () => { const c = await getConfig(list); if (c?.token !== token || c.dataSourceId !== ds) throw new Changed(); };
  const st = await getState(ds);
  // Another list was synced with it meanwhile (1.6.1 does not refuse that): what that one has read, this one has not.
  if ((st.list ?? MAIN) !== list) { delete st.cursor; delete st.listed; }
  if (list === MAIN) delete st.list;
  else st.list = list;
  st.tried = Date.now();
  await setState(ds, st);
  const p: Pass = {
    list, db: dbOf(list), ds, st, startedAt: new Date().toISOString(), title: 'Name', usable: new Set(), readAll: false, gone: new Set(), failed: new Map(),
    async api(...args) { await same(); const r = await notionFetch(token, ...args); await same(); return r; },
  };
  try {
    await checkColumns(p);
    await sendDeletes(p);
    reading();
    const from = Date.now();
    await readChanges(p);
    await setState(ds, st);
    if (full || !st.listed || Date.now() - st.listed > LIST_EVERY_MS) {
      await lookForTrashed(p);
      st.listed = from; // what changed since then can be missing from it
    }
    await sendEdits(p);
    const left = new Set(await waiting(list, ds));
    await pending(list, (ids) => ids.filter((id) => left.has(id)));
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

/** Lists with a pass that has not ended. */
const busy = new Set<ListId>();
/** One pass at a time for one list. Lists do not wait for each other: a wrong key, a long wait or no answer holds up only its own list. */
function runner(list: ListId) {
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
    if (ids.length) await queue(list, ids);
    if (maxAge) {
      const ds = (await getConfig(list))?.dataSourceId;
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
      busy.add(list);
      running = pass(list, runningFull, () => { reading = true; }).finally(() => { running = undefined; reading = false; busy.delete(list); });
      return running;
    });
    return next;
  }
  /** When nothing runs any more. */
  async function idle() { while (running || next) await (running ?? next)!.catch(() => {}); }
  return { start, idle };
}
const runners = new Map<ListId, ReturnType<typeof runner>>();
function start(list: ListId, req: SyncRequest) {
  let run = runners.get(list);
  if (!run) runners.set(list, (run = runner(list)));
  return run.start(req);
}
/** For a list that was removed: waits for the pass that is under way, then empties the queue. In turn, so that nothing asked before fills it again. */
export async function endSync(list: ListId): Promise<void> {
  await runners.get(list)?.idle();
  await pending(list, () => []);
}

const failed = (e: unknown) => console.error('OpenCart: sync', e);

/** The lists nobody asked about: with each sync the one that has waited longest with changes to send, if that is OTHERS_EVERY_MS. Else a change
 *  saved offline would wait until someone opens its list again. One that is
 *  still being synced is passed over, or a long wait would hold up the rest. One at a time, or ten lists without a connection would all ask at once. */
async function sendOthers(asked: ListId) {
  const due: { id: ListId; ds: string; tried: number }[] = [];
  for (const { id } of await getLists()) {
    const ds = id !== asked && !busy.has(id) && (await getConfig(id))?.dataSourceId;
    if (!ds) continue;
    const tried = (await getState(ds)).tried ?? 0, age = Date.now() - tried;
    if (age < 0 || age >= OTHERS_EVERY_MS) due.push({ id, ds, tried });
  }
  for (const { id, ds } of due.sort((a, b) => a.tried - b.tried)) if ((await waiting(id, ds)).length) return start(id, { maxAge: OTHERS_EVERY_MS });
}

export async function requestSync(list: ListId, req: SyncRequest = {}): Promise<SyncReport | null> {
  await known(list);
  sendOthers(list).catch(failed); // not awaited: whoever asked waits only for this list
  await start(list, req);
  const c = await getConfig(list), ds = c?.dataSourceId;
  if (!ds) {
    const stop = c && (await getStop(list));
    return stop ? { synced: 0, waiting: await dbOf(list).items.count(), error: stopText(stop, await mixedWith(list, stop.list)) } : null;
  }
  const left = await waiting(list, ds);
  const items = (await dbOf(list).items.toCollection().primaryKeys()) as string[];
  return { synced: items.filter((id) => !left.includes(id)).length, waiting: left.length, error: (await getState(ds)).error };
}

/** How many items are on both lists. */
export async function mixedWith(list: ListId, other: ListId): Promise<number> {
  if (!(await getList(other))) return 0; // its database would be made again
  return bothHave(list, other);
}
export const bothHave = async (list: ListId, other: ListId) =>
  (await dbOf(other).items.bulkGet((await dbOf(list).items.toCollection().primaryKeys()) as string[])).filter(Boolean).length;

/** Why this list is not synced any more, and what to do before it is again. mixed: how many items are on both lists. */
export const stopText = ({ name }: Stop, mixed: number) =>
  `This list was connected to the Notion database of your list "${name}", so OpenCart has stopped syncing it. `
  + (mixed ? `${mixed} item${mixed === 1 ? ' is' : 's are'} on both lists, so the two are probably mixed. ` : `Items of the two lists can be mixed. `)
  + `First delete here what belongs to "${name}", and there what belongs here: this list is not connected, so deleting here changes nothing in Notion. Then choose a database for this list in Settings. What is still on the list is copied to it.`;

/** The alarm, one for all lists: only for new lines without a clear answer. A line Notion refuses has had its answer: trying it here would set the alarm again, without end. */
export async function syncWaiting() {
  await Promise.all((await getLists()).map(async ({ id: list }) => {
    const ds = (await getConfig(list))?.dataSourceId;
    if (!ds) return;
    const unsure = (await waiting(list, ds)).map((id) => creatingKey(ds, id));
    if (unsure.length && Object.keys(await browser.storage.local.get(unsure)).length) await requestSync(list);
  }).map((p) => p.catch(failed)));
}
export const watchWaiting = () => browser.alarms.onAlarm.addListener((a) => { if (a.name === ALARM) syncWaiting().catch(failed); });
