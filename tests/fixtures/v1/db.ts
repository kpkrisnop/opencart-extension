// Frozen copy of the V1 code (git e52a819) for the migration tests. Do not update it.
import Dexie, { type Table } from 'dexie';
import type { Item } from './schema';
import { mergeItem } from './merge';

export class OpenCartDB extends Dexie {
  items!: Table<Item, string>;
  constructor(name = 'opencart') {
    super(name);
    this.version(1).stores({ items: 'id, site, project, status, *tags, updatedAt' });
  }
}

export const db = new OpenCartDB();

export interface SaveResult { item: Item; merged: boolean }

/** Insert or merge each item by id, in one transaction. Cart lines that share an id become one record with their quantities added. */
export function saveItems(items: Item[], database: OpenCartDB = db): Promise<SaveResult[]> {
  return database.transaction('rw', database.items, async () => {
    const out = new Map<string, SaveResult>();
    for (const it of items) {
      const same = out.get(it.id);
      const old = same?.item ?? (await database.items.get(it.id));
      const item = old ? mergeItem(old, it) : it;
      if (same && it.capturedFrom === 'cart') item.qty = same.item.qty + it.qty;
      await database.items.put(item);
      out.set(it.id, { item, merged: same ? same.merged : !!old });
    }
    return [...out.values()];
  });
}