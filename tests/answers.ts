import 'fake-indexeddb/auto';
import { saveItems, type OpenCartDB, type SaveResult } from '../src/lib/db';
import type { Answers, Kind } from '../src/lib/save-plan';
import type { Item } from '../src/lib/schema';

/** Save as a person does: look at the question, then give each product this answer. */
export async function answer(save: (answers: Answers) => Promise<SaveResult>, kind: Kind, of: string = ''): Promise<SaveResult> {
  const { duplicates } = await save({});
  if (!duplicates.length) throw new Error('there was no question');
  return save(Object.fromEntries(duplicates.map((d) => {
    const fits = d.options.filter((o) => o.kind === kind && (!of || o.line?.id === of));
    if (fits.length !== 1) throw new Error(`${fits.length} answers "${kind}"`);
    return [d.key, { option: fits[0]!.id, seen: d.seen }];
  })));
}
export const saveWith = (items: Item[], kind: Kind, db: OpenCartDB, of?: string) => answer((a) => saveItems(items, a, db), kind, of);
