import { loadAdapters } from './adapters';
import { db, type OpenCartDB } from './db';
import { idIsKey, productKey } from './merge';
import { fromV1 } from './migrate';
import { noteImported } from './names';
import { ItemSchema, type Item } from './schema';

export interface ImportReport {
  added: number;
  updated: number;
  unchanged: number;
  /** row counts from 1. */
  rejected: { row: number; name: string; why: string }[];
  /** Ids of the added and updated items, to sync. */
  changed: string[];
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

/** Add the items of a JSON export (V1 or V2) to the list. For an id that is already there the newer updatedAt wins, but "bought" on either side stays: losing it means buying twice. Bad rows are skipped and reported. */
export async function importItems(text: string, database: OpenCartDB = db): Promise<ImportReport> {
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
  await noteImported(good.filter((it) => !it.addedBy).map((it) => it.id)); // first: a line must not be here without the note
  await database.transaction('rw', database.items, async () => {
    for (const it of good) {
      const old = await database.items.get(it.id);
      const newer = !old || Date.parse(it.updatedAt) > Date.parse(old.updatedAt), bought = [it.status, old?.status].includes('bought');
      if (!newer && (!bought || old.status === 'bought')) { out.unchanged++; continue; }
      await database.items.put(!newer ? { ...old, status: 'bought', updatedAt: new Date().toISOString() } : bought ? { ...it, status: 'bought' } : it);
      out[old ? 'updated' : 'added']++;
      out.changed.push(it.id);
    }
  });
  out.changed = [...new Set(out.changed)];
  return out;
}
