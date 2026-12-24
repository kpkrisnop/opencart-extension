import Dexie, { type Table } from 'dexie';
import { loadAdapters, SHOPS_KEY } from './adapters';
import { GONE, localName, MAIN, REMOVED_KEY, removedLists, type ListId } from './lists';
import { currentKey, mergeItem } from './merge';
import { fromV1 } from './migrate';
import type { Arrival } from './move';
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
  /** Lines deleted here whose Notion row still has to go to the trash. sent: the request may have been made. Two more kinds stand here, under names no
   *  Notion database has: with "arrival" what a move brought here, see move.ts, and with "undo" what was deleted here, as it was. */
  deleted!: Table<{ ds: string; id: string; sent?: true; arrival?: Arrival; undo?: { was: Item; by: string; at: number; /** Undo has put it back. */ back?: true; /** Someone else had deleted it in Notion before: it stays deleted. */ theirs?: true } }, [string, string]>;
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
 *  by: the mark of this delete, for undoDelete. Gives how many there were: another window can have been faster. */
export function deleteItems(ids: string[], ds: string | null | undefined, database: OpenCartDB, by = ''): Promise<number> {
  return database.transaction('rw', database.items, database.deleted, async () => {
    const at = Date.now(), items = (await database.items.bulkGet(ids)).filter((x): x is Item => !!x), here = items.map((it) => it.id);
    await database.items.bulkDelete(here);
    if (ds) {
      // Asked for before, taken back, and not looked at by the sync yet: "sent" must stay.
      const known = await database.deleted.bulkGet(here.map((id) => [ds, id] as [string, string]));
      await database.deleted.bulkPut(here.filter((_, i) => !known[i]).map((id) => ({ ds, id })));
    }
    await database.deleted.where('ds').equals(REMOVED).filter((d) => d.undo!.at < at - KEEP_MS).delete();
    if (by) await database.deleted.bulkPut(items.map((was) => ({ ds: REMOVED, id: was.id, undo: { was, by, at } })));
    return items.length;
  });
}

/** "Your name": kept on this computer and saved on new lines. '' until it is entered; nothing can be saved before. */
export const getYourName = async (): Promise<string> => String((await browser.storage.local.get('yourName')).yourName ?? '').trim();
export async function setYourName(name: string) {
  const yourName = name.trim();
  if (!yourName) throw new Error('The name is empty.');
  await browser.storage.local.set({ yourName });
}

/** add: quantities summed. replace: the new quantity. separate: a line of its own. */
export type Answer = 'add' | 'replace' | 'separate';

export interface Duplicate {
  productKey: string;
  /** The open line that is already on the list. */
  existing: Item;
  /** What would be saved; cart rows of the same choice are already summed. */
  fresh: Item;
  /** The answers that make sense. "separate" only when the save names no project and the line is in one. */
  answers: Answer[];
}

/** When duplicates is not empty, nothing was written: ask, then save the same items again with the answers. */
export interface SaveResult { saved: { item: Item; merged: boolean }[]; duplicates: Duplicate[] }

const isOpen = (it: Item) => it.status === 'want' || it.status === 'in-cart';
const latest = (lines: Item[]) => lines.reduce<Item | undefined>((a, b) => (a && a.updatedAt >= b.updatedAt ? a : b), undefined);

/**
 * Save captured items as list lines. An open line of the same product in the same project is never changed without an
 * answer; another project, or only bought/dropped lines, makes a new line. Check and write are one transaction,
 * and look only in this list.
 * answers: one for all duplicates, or one per productKey (a duplicate without an answer is returned again).
 */
export function saveItems(items: Item[], answers: Answer | Record<string, Answer>, database: OpenCartDB): Promise<SaveResult> {
  return database.transaction('rw', database.items, async () => {
    // Two rows of one cart can be the same choice: one line with their quantities added.
    const fresh = new Map<string, Item>();
    for (const it of items) {
      const same = fresh.get(it.productKey);
      fresh.set(it.productKey, same ? mergeItem(same, it, it.capturedFrom === 'cart' ? 'add' : 'replace') : it);
    }
    const saved: SaveResult['saved'] = [], duplicates: Duplicate[] = [];
    for (const [productKey, it] of fresh) {
      const lines = await database.items.where('productKey').equals(productKey).toArray();
      const open = lines.filter(isOpen);
      const here = latest(open.filter((l) => l.project === it.project));
      const existing = here ?? (it.project === null ? latest(open) : undefined);
      const allowed: Answer[] = here ? ['add', 'replace'] : ['add', 'replace', 'separate'];
      const answer = typeof answers === 'string' ? answers : answers[productKey];
      if (!existing || (answer === 'separate' && allowed.includes(answer))) {
        saved.push({ item: it, merged: false });
      } else if (answer && allowed.includes(answer)) saved.push({ item: mergeItem(existing, it, answer as 'add' | 'replace'), merged: true });
      else duplicates.push({ productKey, existing, fresh: it, answers: allowed });
    }
    if (duplicates.length) return { saved: [], duplicates };
    await database.items.bulkPut(saved.map((s) => s.item));
    return { saved, duplicates };
  });
}
