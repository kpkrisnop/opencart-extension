import { loadAdapters } from './adapters';
import { dbOf, type OpenCartDB } from './db';
import { getLists, type ListId } from './lists';
import { idIsKey, joinOrders, productKey } from './merge';
import { fromV1 } from './migrate';
import { noteImported } from './names';
import { broughtBy, sortedByImport, type Brought } from './purchases';
import { ItemSchema, type Item } from './schema';

export interface ImportReport {
  added: number;
  updated: number;
  unchanged: number;
  /** row counts from 1. */
  rejected: { row: number; name: string; why: string }[];
  /** Ids of the added and updated items, to sync. */
  changed: string[];
  /** So many purchases waited to be sorted, and are sorted now: their Bought line came back. */
  sorted?: number;
}

function read(row: any): Item | string {
  if (!row || typeof row !== 'object') return 'not an item';
  // A V1 export has "variant" where V2 has "variants".
  const r = ItemSchema.safeParse('variant' in row && !('variants' in row) ? fromV1(row) : row);
  if (r.success) {
    const it = r.data;
    // A V1 id is its own key. Any other key is computed again: a wrong one would merge later saves into another product.
    const v1Key = !idIsKey(it.site, it.productId) && it.productKey === it.id && it.id.startsWith(`${it.site}:${it.productId}`);
    return v1Key ? it : { ...it, productKey: productKey(it.site, it.productId, it.variants) };
  }
  const i = r.error.issues[0]!;
  return `${i.path.join('.')}: ${i.message}`;
}

/** What of this file is on a list already, by id or as the same product in the same variant: an item that was moved has a new id. An id that is
 *  on this list is only brought up to date and does not count. here: products that are on this list with another id. With one list nothing counts, as before there were several. */
export async function alsoOn(text: string, list: ListId): Promise<{ count: number; on: string[]; here: number }> {
  const out = { count: 0, on: [] as string[], here: 0 }, lists = await getLists();
  let rows: unknown;
  try { rows = JSON.parse(text); } catch { return out; } // the import says what is wrong
  if (!Array.isArray(rows) || lists.length < 2) return out;
  await loadAdapters().catch(() => {});
  const own = new Set(await dbOf(list).items.toCollection().primaryKeys());
  // A line from V1 or from Notion can have a key of its own, and one that was moved from there gets the usual one. So all of them are looked for.
  const file = rows.flatMap((row) => { const it = read(row); return typeof it === 'string' || own.has(it.id) ? [] : [{ id: it.id, keys: [it.productKey, String(row.productKey), productKey(it.site, it.productId, it.variants)] }]; }), found = new Set<string>();
  for (const l of lists) {
    const items = await dbOf(l.id).items.toArray(), ids = new Set(items.map((it) => it.id)), keys = new Set(items.map((it) => it.productKey));
    const there = file.filter((it) => ids.has(it.id) || it.keys.some((k) => keys.has(k)));
    for (const it of there) found.add(it.id);
    if (l.id === list) out.here = there.length;
    else if (there.length) out.on.push(l.name);
  }
  out.count = found.size;
  return out;
}

/** Add the items of a JSON export (V1 or V2) to this list. For an id that is already there the newer updatedAt wins, but "bought" on either side stays: losing it means buying twice. So do
 *  the orders of both, which only this computer and its backups know. A purchase that waits with such an order is sorted then, on whatever list it waits. Bad rows are skipped and reported. */
export async function importItems(text: string, database: OpenCartDB): Promise<ImportReport> {
  let rows: unknown;
  try { rows = JSON.parse(text); } catch { throw new Error('This is not a JSON file.'); }
  if (!Array.isArray(rows)) throw new Error('This is not an OpenCart export: it should hold a list of items.');
  await loadAdapters().catch(() => {}); // the keys below follow the adapters in use
  const out: ImportReport = { added: 0, updated: 0, unchanged: 0, rejected: [], changed: [] };
  const good: Item[] = [];
  rows.forEach((row, i) => {
    const it = read(row);
    if (typeof it === 'string') out.rejected.push({ row: i + 1, name: String(row?.name ?? '').slice(0, 60), why: it });
    else good.push(it);
  });
  await noteImported(good.filter((it) => !it.addedBy).map((it) => it.id), database.list); // first: a line must not be here without the note
  const brought: Brought = [];
  const settle = async (db: OpenCartDB) => {
    if (!brought.length) return;
    const sorted = sortedByImport(await db.purchases.where('orderId').anyOf(brought.map((b) => b.id)).toArray(), brought);
    await db.purchases.bulkPut(sorted);
    if (sorted.length) out.sorted = (out.sorted ?? 0) + sorted.length;
  };
  await database.transaction('rw', database.items, database.purchases, async () => {
    for (const it of good) {
      const old = await database.items.get(it.id);
      const newer = !old || Date.parse(it.updatedAt) > Date.parse(old.updatedAt), bought = [it.status, old?.status].includes('bought');
      const orders = joinOrders(old?.orders, it.orders), buy = bought && old?.status !== 'bought';
      if (!newer && !buy && (orders.orders?.length ?? 0) === (old.orders?.length ?? 0)) { out.unchanged++; continue; }
      const now: Item = { ...(newer ? it : old), ...orders, ...(bought && { status: 'bought' as const }), ...(!newer && buy && { updatedAt: new Date().toISOString() }) };
      await database.items.put(now);
      brought.push(...broughtBy(now, old));
      out[old ? 'updated' : 'added']++;
      out.changed.push(it.id);
    }
    await settle(database);
  });
  for (const { id } of await getLists()) if (id !== database.list) await settle(dbOf(id));
  out.changed = [...new Set(out.changed)];
  return out;
}
