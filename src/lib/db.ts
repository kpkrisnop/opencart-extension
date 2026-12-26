import Dexie, { type Table } from 'dexie';
import { loadAdapters, SHOPS_KEY } from './adapters';
import { GONE, localName, MAIN, REMOVED_KEY, removedLists, type ListId } from './lists';
import { currentKey, productKey } from './merge';
import { fromV1 } from './migrate';
import type { Arrival } from './move';
import type { Purchase } from './purchases';
import { known, planSave, projectKey, seenText, sumRows, type Answers, type Duplicate } from './save-plan';
import type { Row } from '../sinks/rows';
import type { Item } from './schema';

/** One list. Get it with dbOf(): there is no database that is used when none is named. */
export class OpenCartDB extends Dexie {
  /** Whose lines these are. */
  readonly list: ListId;
  items!: Table<Item, string>;
  /** The untouched V1 rows, kept in case the upgrade got something wrong. */
  itemsV1!: Table<any, string>;
  /** What was last seen in Notion, per data source and item. */
  rows!: Table<Row, [string, string]>;
  /** Lines deleted here whose Notion row still has to go to the trash. sent: the request may have been made. used: OpenCart deleted it, not a person: the
   *  line as it comes back if someone else has marked it as bought, see sendDeletes in sync.ts. Two more kinds stand here, under names no
   *  Notion database has: with "arrival" what a move brought here, see move.ts, and with "undo" what was deleted here, as it was. */
  deleted!: Table<{ ds: string; id: string; sent?: true; used?: Item; arrival?: Arrival; undo?: { was: Item; by: string; at: number; /** Undo has put it back. */ back?: true; /** Someone else had deleted it in Notion before: it stays deleted. */ theirs?: true; /** By purchase, how it was sorted onto this line. It is to sort again since. */ sorted?: Record<string, Pick<Purchase, 'decidedAt' | 'done'>> } }, [string, string]>;
  /** What was bought by a shop's page of orders, and what the person made of it. Not items: in no count, total or export, and never sent to Notion. */
  purchases!: Table<Purchase, string>;
  constructor(name: string) {
    super(name);
    this.list = name.startsWith('opencart-') ? (name.slice('opencart-'.length) as ListId) : MAIN;
    this.version(1).stores({ items: 'id, site, project, status, *tags, updatedAt' });
    // One transaction: if any step fails, the V1 database stays as it was.
    this.version(2).stores({ items: 'id, productKey, site, project, status, *tags, updatedAt', itemsV1: 'id' }).upgrade(async (tx) => {
      const rows = await tx.table('items').toArray();
      await tx.table('itemsV1').bulkAdd(rows);
      await tx.table('items').bulkPut(rows.map(fromV1));
    });
    this.version(3).stores({ rows: '[ds+id], ds', deleted: '[ds+id], ds' });
    this.version(4).stores({ purchases: 'id, orderId, productKey, state' });
    // At every opening, also when Dexie opens it again by itself: a page that asked just before the list was removed has made its database again.
    if (this.list !== MAIN) this.on('ready', async () => {
      if (!(await removedLists()).includes(this.list)) return;
      setTimeout(() => { this.close(); Dexie.delete(this.name).catch(() => {}); });
      throw new Error(GONE);
    }, true);
    // A page of the old version, still open while the extension updates, can write a V1 row after the upgrade.
    this.on('ready', async (vip) => {
      const own = vip as OpenCartDB; // not "this": after waiting for extension storage that would wait for this very hook, forever
      const rows = await own.items.filter((r) => !r.variants).toArray();
      if (rows.length) {
        await own.itemsV1.bulkPut(rows);
        await own.items.bulkPut(rows.map(fromV1));
      }
      // Never a reason not to open the list: a key that stays wrong is corrected at the next opening.
      try {
        await loadAdapters();
        await correctKeys(own);
      } catch (e) { console.error('OpenCart: product keys', e); }
    });
  }
}

/** Lines saved before their shop got or lost "idPerVariant". Lines are never joined, also when two now share a key.
 *  The key is never sent to Notion, so updatedAt stays and nothing is synced. */
export async function correctKeys(database: OpenCartDB) {
  const old = (p: Purchase) => p.productId !== null && p.productKey !== productKey(p.site, p.productId, p.variants);
  await database.purchases.filter(old).modify((p) => { p.productKey = productKey(p.site, p.productId!, p.variants); });
  const wrong = (it: Item) => it.productKey !== currentKey(it);
  const ids = (await database.items.filter(wrong).toArray()).map((it) => it.id);
  if (!ids.length) return;
  // Only the key, and only where it is still wrong: another tab may be saving, and every write redraws open lists.
  await database.transaction('rw', database.items, async () => {
    for (const it of await database.items.bulkGet(ids)) if (it && wrong(it)) await database.items.update(it.id, { productKey: currentKey(it) });
  });
}

const open = new Map<ListId, OpenCartDB>();
/** The lines of one list. The database is made at the first use, so ask only for a list that there is. */
export function dbOf(list: ListId): OpenCartDB {
  let db = open.get(list);
  if (!db) open.set(list, (db = new OpenCartDB(localName(list))));
  return db;
}

/** For a list that was removed: it cannot be opened again from here, and holds up nobody who deletes it. */
export const closeList = (list: ListId) => open.get(list)?.close();
browser.storage.onChanged?.addListener((changes, area) => {
  if (area === 'local' && REMOVED_KEY in changes) removedLists().then((ids) => ids.forEach(closeList)).catch((e) => console.error('OpenCart: lists', e));
});

// The worker stored other adapters: every open page and the worker itself follow. Each corrects the keys after it has the new
// adapters, so a page that was still using the old ones cannot have the last word.
browser.storage.onChanged?.addListener((changes, area) => {
  if (area === 'local' && SHOPS_KEY in changes) loadAdapters().then(() => Promise.all([...open.values()].map(correctKeys))).catch((e) => console.error('OpenCart: product keys', e));
});

/** Undo is offered for seconds. What it needs is deleted with the next move or delete after this. */
export const KEEP_MS = 60 * 60_000;
export const REMOVED = 'removed';
/** Delete lines. ds: the connected Notion data source, whose rows then go to the trash; recorded together with the delete, so it cannot get lost.
 *  by: the mark of this delete, for undoDelete. used: for a delete that no person asked for, see "deleted" above. Gives how many there were: another window can have been faster. */
export function deleteItems(ids: string[], ds: string | null | undefined, database: OpenCartDB, by = '', used?: (it: Item) => Item | undefined): Promise<number> {
  return database.transaction('rw', database.items, database.deleted, async () => {
    const at = Date.now(), items = (await database.items.bulkGet(ids)).filter((x): x is Item => !!x), here = items.map((it) => it.id);
    await database.items.bulkDelete(here);
    if (ds) {
      // Asked for before, taken back, and not looked at by the sync yet: "sent" must stay.
      const known = await database.deleted.bulkGet(here.map((id) => [ds, id] as [string, string]));
      await database.deleted.bulkPut(items.map((it, i) => { const line = used?.(it); return { ds, id: it.id, ...(known[i]?.sent && { sent: true as const }), ...(line && { used: line }) }; }));
    }
    await database.deleted.where('ds').equals(REMOVED).filter((d) => d.undo!.at < at - KEEP_MS).delete();
    if (by) await database.deleted.bulkPut(items.map((was) => ({ ds: REMOVED, id: was.id, undo: { was, by, at } })));
    return items.length;
  });
}

/** For "used" in "deleted": the pieces of this line are on another one now. "Bought" went along with them, and so did its orders, which count once. */
export const usedUp = ({ orders, ...line }: Item): Item | undefined => (line.status === 'bought' ? undefined : line);

/** "Your name": kept on this computer and saved on new lines. '' until it is entered; nothing can be saved before. */
export const getYourName = async (): Promise<string> => String((await browser.storage.local.get('yourName')).yourName ?? '').trim();
export async function setYourName(name: string) {
  const yourName = name.trim();
  if (!yourName) throw new Error('The name is empty.');
  await browser.storage.local.set({ yourName });
}

/** When duplicates is not empty, nothing was written: ask, then save the same items again with the answers. */
export interface SaveResult {
  saved: { item: Item; merged: boolean }[];
  duplicates: Duplicate[];
  /** In cart already, as many as in this cart: nothing was changed. unused: see Plan. */
  same: { item: Item; unused: boolean }[];
  /** All lines that were changed or made, to sync. */
  ids: string[];
}

/**
 * Save captured items as list lines. A line that is there is never changed without an answer, and an answer counts only as long as the list and
 * the page are as they were when it was given: else the question comes back with the new numbers. Bought and Dropped lines are never touched.
 * What an answer does is in save-plan.ts. Check and write are one transaction, and look only in this list.
 * answers: one per duplicate, by its key. ds: the connected Notion data source, for a line that goes because its pieces are on another one.
 */
export function saveItems(items: Item[], answers: Answers, database: OpenCartDB, ds?: string | null): Promise<SaveResult> {
  return database.transaction('rw', database.items, database.deleted, async () => {
    const rows = sumRows(items), out: SaveResult = { saved: [], duplicates: [], same: [], ids: [] };
    /** The lines as this save leaves them. */
    const put = new Map<string, Item>(), gone = new Set<string>();
    const write = (now: Item, merged: boolean) => { put.set(now.id, now); out.saved.push({ item: now, merged }); };
    for (const fresh of rows) {
      const stored = known(fresh) ? await database.items.where('productKey').equals(fresh.productKey).toArray() : [];
      const others = rows.filter((r) => r.productKey === fresh.productKey).map(projectKey).filter((p) => p !== projectKey(fresh));
      // Rows of one save with other projects are lines of their own, and each looks only at its own.
      const lines = stored.filter((l) => !gone.has(l.id)).map((l) => put.get(l.id) ?? l).filter((l) => !others.includes(projectKey(l)));
      const plan = planSave(fresh, lines);
      if ('make' in plan) { write(plan.make, false); continue; }
      if ('same' in plan) { out.same.push({ item: fresh, unused: plan.unused }); continue; }
      const key = fresh.productKey + ' ' + projectKey(fresh), seen = seenText(fresh, lines), answer = answers[key];
      const chosen = answer?.seen === seen ? plan.ask.options.find((o) => o.id === answer.option) : undefined;
      if (!chosen) { out.duplicates.push({ key, productKey: fresh.productKey, fresh, ...plan.ask, seen, again: !!answer }); continue; }
      const [first, ...more] = chosen.changes;
      write(first!.now!, chosen.kind !== 'separate');
      for (const { was, now } of more) if (now) put.set(now.id, now); else gone.add(was!.id);
    }
    if (out.duplicates.length) return { saved: [], duplicates: out.duplicates, same: [], ids: [] };
    await database.items.bulkPut([...put.values()]);
    if (gone.size) await deleteItems([...gone], ds, database, '', usedUp);
    return { ...out, ids: [...put.keys()] };
  });
}
