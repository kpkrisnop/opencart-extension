// src/lib/move.ts of 1.7.0 (5288bb1), unchanged except for the paths, to make what it leaves behind when it is cut off.
import { getConfig, settleClash } from '../src/sinks/notion';
import { dbOf } from '../src/lib/db';
import { known, locked, type ListId } from '../src/lib/lists';
import { noteImported } from '../src/lib/names';
import type { Item } from '../src/lib/schema';

// Moving and copying items to another list. Two databases cannot change in one step, so the target is written first and the source deleted
// after it: whatever stops in between, an item is on one of the lists or on both, never on none.

/** Under way from one list to another, in extension storage: per item its id on the target, and the item as text as it was put there.
 *  A move that was cut off leaves this, and trying again goes on with the same line instead of making a second one. */
type Journal = Record<string, { id: string; was: string }>;
export const movingKey = (from: ListId, to: ListId) => `moving:${from}>${to}`;
/** At most so many items are in the journal: extension storage is small. */
const AT_ONCE = 50;

export interface Moved {
  /** The new ids, on the target. */
  done: string[];
  /** Not moved: the product is already on the target in the same variant. Nothing about it changed, on either list. */
  there: Item[];
  /** The name of one that is being edited. Then nothing was moved. */
  open?: string;
}

/** Everything goes along: notes, status, price history and names. Nothing that is about the Notion of the source does: a new line has a new id,
 *  no stored copy of a row, and no colours. anyway: also what is already there, as a line of its own. */
export const moveItems = (from: ListId, to: ListId, ids: string[], { copy = false, anyway = false, unsaved }: { copy?: boolean; anyway?: boolean; /** Asked when the move begins. */ unsaved?: () => Promise<string | undefined> } = {}): Promise<Moved> => settleClash().then(() => locked('items', async () => {
  // settleClash: a first list that wrongly has the database of another one loses it before, or the deletes would be meant for the other's rows.
  if (from === to) throw new Error('This is the same list.');
  const src = dbOf(await known(from)), dst = dbOf(await known(to)), key = movingKey(from, to);
  const open = await unsaved?.();
  if (open) return { done: [], there: [], open };
  const journal: Journal = copy ? {} : (((await browser.storage.local.get(key))[key] as Journal | undefined) ?? {});
  const store = async () => { if (!copy) await (Object.keys(journal).length ? browser.storage.local.set({ [key]: journal }) : browser.storage.local.remove(key)); };
  /** Lines this move brought there itself. They are no reason to stop. */
  const own = new Set(Object.values(journal).map((j) => j.id));
  const out: Moved = { done: [], there: [] };

  /** One look at these items. Gives those that changed here meanwhile and have to be looked at again. */
  async function round(ids: string[]): Promise<string[]> {
    const items = (await src.items.bulkGet(ids)).filter((x): x is Item => !!x);
    const add = (it: Item) => { const id = crypto.randomUUID(); journal[it.id] = { id, was: JSON.stringify(it) }; own.add(id); };
    for (const it of items) {
      const id = journal[it.id]?.id;
      // Deleted there since: its delete may still be on the way to Notion and would take a line with this id along.
      if (!id || (!(await dst.items.get(id)) && ((await dst.deleted.filter((d) => d.id === id).count()) || (await dst.rows.filter((r) => r.id === id).count())))) add(it);
    }
    await store();
    // Before they are there: Settings must not offer to put this person's name on them.
    await noteImported(items.filter((it) => !it.addedBy && !it.priceBy && !it.priceHistory.some((p) => p.by)).map((it) => journal[it.id]!.id), to);

    const there: Item[] = [], clash: Item[] = [], arrived: Item[] = [];
    await dst.transaction('rw', dst.items, async () => {
      for (const it of items) {
        const { id, was } = journal[it.id]!, now = JSON.stringify(it), line = await dst.items.get(id), has = line && JSON.stringify({ ...line, id: it.id });
        if (!line) {
          if (!anyway && (await dst.items.where('productKey').equals(it.productKey).filter((l) => !own.has(l.id)).count())) { there.push(it); continue; }
          await dst.items.put({ ...it, id });
        } else if (has !== now && now !== was) {
          // Edited here after it was put there. If it was edited there too, neither may win in silence.
          if (has !== was) { clash.push(it); continue; }
          await dst.items.put({ ...it, id });
        }
        arrived.push(it);
      }
    });
    out.there.push(...there, ...(anyway ? [] : clash));
    for (const it of there) delete journal[it.id];
    if (anyway) clash.forEach(add);
    // Only now: before the write it would say that the target has what it has not.
    for (const it of arrived) journal[it.id]!.was = JSON.stringify(it);
    await store();
    if (copy) { out.done.push(...arrived.map((it) => journal[it.id]!.id)); return []; }

    const c = await getConfig(from), ds = c?.token ? c.dataSourceId : undefined, again = anyway ? clash.map((it) => it.id) : [];
    await src.transaction('rw', src.items, src.deleted, async () => {
      for (const it of arrived) {
        const now = await src.items.get(it.id);
        if (now && JSON.stringify(now) !== JSON.stringify(it)) { again.push(it.id); continue; } // edited, or read from Notion, meanwhile
        if (!now) continue; // deleted meanwhile, and with a note for Notion
        await src.items.delete(it.id);
        if (ds) await src.deleted.put({ ds, id: it.id });
      }
    });
    for (const it of arrived) if (!again.includes(it.id)) { out.done.push(journal[it.id]!.id); delete journal[it.id]; }
    await store();
    return again;
  }

  const all = [...new Set(ids)], step = copy ? all.length || 1 : AT_ONCE;
  for (let i = 0; i < all.length; i += step) {
    let left = all.slice(i, i + step);
    for (let n = 0; left.length; n++) {
      if (n > 50) throw new Error('These items keep changing. Try again.'); // they are on both lists, and trying again goes on
      left = await round(left);
    }
  }
  return out;
}));
