import { CREATING } from '../sinks/sync';
import { db } from './db';
import type { Item } from './schema';

const IMPORTED = 'imported';
/** Lines from a file can be another person's. */
export async function noteImported(ids: string[]) {
  if (!ids.length) return;
  const old = ((await browser.storage.local.get(IMPORTED))[IMPORTED] ?? []) as string[];
  await browser.storage.local.set({ [IMPORTED]: [...new Set([...old, ...ids])] });
}

/** Lines saved here before there was a name. A line that was ever in Notion, came from a file or shows any name can be someone else's: never guessed. */
async function unnamed(): Promise<(items: Item[], rows: [string, string][]) => Item[]> {
  const stored = await browser.storage.local.get(null);
  const making = Object.keys(stored).filter((k) => k.startsWith(CREATING)); // may be in Notion already
  const imported = new Set((stored[IMPORTED] ?? []) as string[]);
  return (items, rows) => {
    const shared = new Set(rows.map(([, id]) => id));
    return items.filter((it) => !it.addedBy && !it.priceBy && !it.priceHistory.some((p) => p.by) && it.adapterVersion !== 'Notion'
      && !shared.has(it.id) && !imported.has(it.id) && !making.some((k) => k.endsWith(':' + it.id)));
  };
}
const keys = () => db.rows.toCollection().primaryKeys() as unknown as Promise<[string, string][]>;

export async function countUnnamed(): Promise<number> {
  const pick = await unnamed();
  return pick(await db.items.toArray(), await keys()).length;
}

/** Put the name on them. Gives how many. updatedAt stays: nothing about the product changed. */
export async function nameItems(name: string): Promise<number> {
  const pick = await unnamed();
  return db.transaction('rw', db.items, db.rows, async () => {
    const mine = pick(await db.items.toArray(), await keys());
    await db.items.bulkPut(mine.map((it) => {
      // The point in the history shows that the price was read from a page.
      const last = it.priceHistory.at(-1);
      return { ...it, addedBy: name, ...(last && last.price === it.price && { priceBy: name, priceHistory: [...it.priceHistory.slice(0, -1), { ...last, by: name }] }) };
    }));
    return mine.length;
  });
}
