import { getConfig, settleClash } from '../sinks/notion';
import { alike } from '../sinks/rows';
import { queue } from '../sinks/sync';
import { dbOf, KEEP_MS, REMOVED, usedUp, type OpenCartDB } from './db';
import { known, locked, type ListId } from './lists';
import { combine, sameInfo } from './merge';
import { noteImported } from './names';
import type { Item } from './schema';

// Moving and copying items to another list. Two databases cannot change in one step, so the target is written first and the source deleted
// after it: whatever stops in between, an item is on one of the lists or on both, never on none.

/** What became of one item on the target. Stored there in the same step as the line itself, so a move that was cut off knows for certain
 *  whether a quantity was added already, and Undo knows what to put back. */
export interface Arrival {
  /** The item as it was taken from the source. */
  was: Item;
  /** The id of its line on the target. */
  line: string;
  /** Combined with a line that was there: that line before. */
  before?: Item;
  /** The line as this step left it. */
  after: Item;
  /** Which move. */
  by: string;
  /** Later steps have a higher one. */
  n: number;
  /** It is gone from the source, or it was a copy: only Undo needs this now. */
  done?: boolean;
}
/** They stand among the deletes, under a name no Notion database has: a store of their own would need a new version of the database, which older versions of OpenCart do not open. */
const arrivals = (from: ListId, copy: boolean) => (copy ? 'copied:' : 'moved:') + from;
/** At most so many items in one step. */
const AT_ONCE = 50;

export interface Moved {
  /** The ids on the list where the items are now. One id can be there twice, when two items were combined with the same line. */
  done: string[];
  /** How many of them were combined with a line that was there. */
  combined: number;
  /** Not done. A move: changed on both lists after it was cut off. Undo: changed or gone on the target meanwhile. */
  left: Item[];
  /** The name of one that is being edited. Then nothing was done. */
  open?: string;
  /** For undoMove. Empty: it cannot be undone. */
  by: string;
  /** Undo: so many lines went from the target only on this computer, because it is not connected now. Their rows are still in its Notion database. */
  stay?: number;
}
type Unsaved = (ids: string[]) => Promise<string | undefined>;

const text = (it: Item) => JSON.stringify(it);
const now = () => new Date().toISOString();
const target = async (list: ListId) => { const c = await getConfig(list); return c?.token ? c.dataSourceId : undefined; };
/** Delete a line inside a transaction, with the note that takes its row out of Notion. The line is on another list now. */
async function drop(db: OpenCartDB, it: Item, ds: string | undefined) {
  await db.items.delete(it.id);
  const used = usedUp(it);
  // "sent" must stay when it was asked for already.
  if (ds) await db.deleted.put({ ds, id: it.id, ...((await db.deleted.get([ds, it.id]))?.sent && { sent: true as const }), ...(used && { used }) });
}

/** Items that a move put on the target and that may still be on the source. */
export const underway = async (from: ListId, to: ListId, ids: string[]) =>
  (await dbOf(await known(to)).deleted.bulkGet(ids.map((id) => [arrivals(from, false), id] as [string, string]))).some((d) => d?.arrival && !d.arrival.done);

/** 1.7.0 kept a journal of a move under way in extension storage: per item the id of its line on the target, and the item as text as it was put there.
 *  What has arrived by it is noted as an arrival, or its quantity would be added to its own line. */
async function readJournal(from: ListId, to: ListId, src: OpenCartDB, dst: OpenCartDB, by: string) {
  const key = `moving:${from}>${to}`, journal = (await browser.storage.local.get(key))[key] as Record<string, { id: string; was: string }> | undefined;
  if (!journal) return;
  const items = (await src.items.bulkGet(Object.keys(journal))).filter((x): x is Item => !!x);
  await dst.transaction('rw', dst.items, dst.deleted, async () => {
    for (const [n, it] of items.entries()) {
      const { id: line, was } = journal[it.id]!, there = await dst.items.get(line), at: [string, string] = [arrivals(from, false), it.id];
      const noted = (await dst.deleted.get(at))?.arrival;
      if (!there || (noted && !noted.done)) continue; // it never came, or this was read before
      // Written once more after an edit, and cut off before the journal said so.
      const item = text({ ...there, id: it.id }) === text(it) ? it : (JSON.parse(was) as Item);
      await dst.deleted.put({ ds: at[0], id: at[1], arrival: { was: item, line, after: { ...item, id: line }, by, n } });
    }
  });
  await browser.storage.local.remove(key); // only now: until then it is read again
}

/** Everything goes along: notes, status, price history and names. Nothing that is about the Notion of the source does: a new line has a new id,
 *  no stored copy of a row, and no colours. What is on the target already with the same information is combined with that line.
 *  by: the same one again when a move goes on. unsaved: asked when the move begins. */
export const moveItems = (from: ListId, to: ListId, ids: string[], { copy = false, by = crypto.randomUUID() as string, unsaved }: { copy?: boolean; by?: string; unsaved?: Unsaved } = {}): Promise<Moved> => settleClash().then(() => locked('items', async () => {
  // settleClash: a first list that wrongly has the database of another one loses it before, or the deletes would be meant for the other's rows.
  if (from === to) throw new Error('This is the same list.');
  const src = dbOf(await known(from)), dst = dbOf(await known(to)), key = arrivals(from, copy);
  const out: Moved = { done: [], combined: 0, left: [], by }, open = await unsaved?.(ids);
  if (open) return { ...out, open };
  let n = Date.now() * 1000;
  await dst.deleted.filter((d) => !!d.arrival?.done && d.arrival.n < (Date.now() - KEEP_MS) * 1000).delete();
  if (!copy) await readJournal(from, to, src, dst, by);
  /** Lines this move made. Two equal lines of the source stay two. */
  const own = new Set((await dst.deleted.where('ds').equals(key).toArray()).flatMap(({ arrival: a }) => (a && !a.before && (!a.done || a.by === by) ? [a.line] : [])));
  /** The line to combine with. An unknown quantity (0) plus a known one would look known. */
  const match = async (it: Item) => (await dst.items.where('productKey').equals(it.productKey).sortBy('createdAt')).filter((l) => !own.has(l.id) && sameInfo(l, it) && (copy || (l.qty > 0 && it.qty > 0)));
  const count = (a: Arrival) => { out.done.push(a.line); if (a.before) out.combined++; };
  /** These are gone from the source. */
  const finish = (ids: string[]) => dst.transaction('rw', dst.deleted, async () => {
    for (const id of ids) {
      const a = (await dst.deleted.get([key, id]))?.arrival;
      if (!a || a.done) continue;
      await dst.deleted.put({ ds: key, id, arrival: { ...a, done: true, by } }); // by: it can have been put there by a try before this one
      count(a);
    }
  });

  /** One look at these items. Gives those that changed here meanwhile and have to be looked at again. */
  async function round(ids: string[]): Promise<string[]> {
    const items = (await src.items.bulkGet(ids)).filter((x): x is Item => !!x), fresh = new Map(items.map((it) => [it.id, crypto.randomUUID() as string]));
    // Before they are there: Settings must not offer to put this person's name on them.
    await noteImported(items.filter((it) => !it.addedBy && !it.priceBy && !it.priceHistory.some((p) => p.by)).map((it) => fresh.get(it.id)!), to);

    const arrived: Item[] = [];
    await dst.transaction('rw', dst.items, dst.deleted, async () => {
      for (const it of items) {
        const old = (await dst.deleted.get([key, it.id]))?.arrival, a = old?.done ? undefined : old;
        // Without its line it was deleted there since. Its delete may still be on the way to Notion, so it comes with a new id.
        const line = a && (await dst.items.get(a.line));
        if (a && line) {
          if (text(it) === text(a.was)) { arrived.push(it); continue; } // it is there, whatever became of it since
          // Edited here after it was put there. If it was edited there too, neither may win in silence. Of a combined line only the quantity counts.
          const later = a.before ? (await dst.deleted.filter((d) => d.arrival?.line === a.line && d.arrival.n > a.n).toArray()).sort((x, y) => x.arrival!.n - y.arrival!.n) : [];
          if (a.before ? line.qty !== (later.at(-1)?.arrival ?? a).after.qty : !alike(line, a.after)) {
            out.left.push(it);
            await dst.deleted.delete([key, it.id]);
            continue;
          }
          // Out of the line again. Then it is looked at as it is now.
          if (a.before) {
            const less = (l: Item) => ({ ...l, qty: +(l.qty - (a.after.qty - a.before!.qty)).toFixed(3) });
            await dst.items.put({ ...(alike(line, a.after) ? a.before : less(line)), updatedAt: now() });
            for (const { arrival: o, ...d } of later) await dst.deleted.put({ ...d, arrival: { ...o!, before: o!.before && less(o!.before), after: less(o!.after) } });
          }
        }
        const again = line && !a!.before ? line.id : undefined, same = again ? [] : await match(it), before = same.find((l) => l.id === it.id) ?? same[0], id = again ?? before?.id ?? fresh.get(it.id)!;
        // With the same id it is the very same line: the first list can hold those of another one (decision 106). Its quantity is there already.
        const after = before ? combine(before, it, !copy && before.id !== it.id, now()) : { ...it, id };
        if (after !== before) await dst.items.put(after);
        if (!before) own.add(id);
        const arrival: Arrival = { was: it, line: id, ...(before && { before }), after, by, n: n++, ...(copy && { done: true }) };
        await dst.deleted.put({ ds: key, id: it.id, arrival });
        if (copy) count(arrival);
        arrived.push(it);
      }
    });
    if (copy) return [];

    const ds = await target(from), again: string[] = [];
    await src.transaction('rw', src.items, src.deleted, async () => {
      for (const it of arrived) {
        const here = await src.items.get(it.id);
        if (here && text(here) !== text(it)) again.push(it.id); // edited, or read from Notion, meanwhile
        else if (here) await drop(src, here, ds); // else: deleted meanwhile, and with a note for Notion
      }
    });
    await finish(ids.filter((id) => !again.includes(id) && !out.left.some((it) => it.id === id)));
    return again;
  }

  const all = [...new Set(ids)], step = copy ? all.length || 1 : AT_ONCE;
  for (let i = 0; i < all.length; i += step) {
    let left = all.slice(i, i + step);
    for (let turn = 0; left.length; turn++) {
      if (turn > 50) throw new Error('These items keep changing. Try again.'); // they are on both lists, and trying again goes on
      left = await round(left);
    }
  }
  return out;
}));

/** Items come back on their list as they were, however far the sync got. The item keeps its row, and what is known about it, so an edit that was not
 *  sent yet stays one, and what others changed is seen. When the row was asked to go, the note stays: the sync then takes it out of the trash.
 *  Queued first, for an item whose row is not known: then what is newer here counts, whenever the next sync succeeds. More: runs in the same step. */
async function putBack(db: OpenCartDB, list: ListId, items: Item[], more?: () => Promise<unknown>) {
  const ids = new Set(items.map((it) => it.id));
  await queue(list, [...ids]);
  await db.transaction('rw', db.items, db.deleted, db.purchases, async () => {
    const there = await db.items.bulkGet(items.map((it) => it.id));
    for (const [i, it] of items.entries()) {
      const here = there[i];
      if (!here || (more && alike(here, it))) await db.items.put(it);
      else if (more) await db.items.put(combine(here, it, false, now())); // back from Notion meanwhile, with changes but without its price history
    }
    // Of any Notion database: the list can have been disconnected meanwhile.
    await db.deleted.filter((d) => ids.has(d.id) && !d.sent && !d.arrival && !d.undo).delete();
    await more?.();
  });
}

const removed = (db: OpenCartDB, by: string) => db.deleted.where('ds').equals(REMOVED).filter((d) => d.undo!.by === by).toArray();
/** Take a delete back, but not what someone else had deleted in Notion before. The notes stay until endUndo, so an interrupted Undo still knows what it was about. */
export const undoDelete = (list: ListId, by: string): Promise<void> => settleClash().then(() => locked('items', async () => {
  const db = dbOf(await known(list)), notes = (await removed(db, by)).filter((d) => !d.undo!.back && !d.undo!.theirs);
  if (notes.length) await putBack(db, list, notes.map((d) => d.undo!.was), async () => {
    await db.deleted.bulkPut(notes.map((d) => ({ ...d, undo: { ...d.undo!, back: true as const } })));
    // The line is Bought with its order again, so what was put back in To sort since is sorted again.
    for (const [id, was] of notes.flatMap((d) => Object.entries(d.undo!.sorted ?? {}))) await db.purchases.where('id').equals(id).and((p) => p.state === 'to-sort').modify((p) => { delete p.before; Object.assign(p, { state: 'sorted', ...was }); });
  });
}));
/** After a look at Notion, or without one (looked: false): what is back, and what went again because someone else deleted it. One that was deleted here once more has another mark and is neither. */
export async function endUndo(list: ListId, by: string, looked: boolean): Promise<Moved> {
  const db = dbOf(await known(list));
  return db.transaction('rw', db.items, db.deleted, async () => {
    const notes = await removed(db, by), there = await db.items.bulkGet(notes.map((d) => d.id)), done = notes.filter((_, i) => there[i]).map((d) => d.id);
    // The others stay for an hour: they still have to be said when the worker stops now. So do all when nobody has looked yet.
    if (looked) await db.deleted.bulkDelete(done.map((id) => [REMOVED, id] as [string, string]));
    return { done, left: notes.filter((_, i) => !there[i]).map((d) => d.undo!.was), combined: 0, by };
  });
}

/** Take a move or copy back: the items on the source as they were, and the target as it was before. The source is written first, for the same
 *  reason as above. Only for lines that are still as the move left them: what someone changed there since stays, and is given back in "left".
 *  How far the sync got does not matter, see putBack. */
export const undoMove = (from: ListId, to: ListId, by: string, unsaved?: Unsaved): Promise<Moved> => settleClash().then(() => locked('items', async () => {
  const src = dbOf(await known(from)), dst = dbOf(await known(to)), out: Moved = { done: [], combined: 0, left: [], by };
  // The last step first: two items can have been combined with one line.
  const all = (await dst.deleted.filter((d) => d.arrival?.by === by && !!d.arrival.done).toArray()).map((d) => ({ at: [d.ds, d.id] as [string, string], copy: d.ds === arrivals(from, true), a: d.arrival! })).sort((x, y) => y.a.n - x.a.n);
  const open = await unsaved?.(all.map(({ a }) => a.line));
  if (open) return { ...out, open };
  const [dsFrom, dsTo] = [await target(from), await target(to)];

  // Look first: nothing comes back for a line that has changed.
  const lines = new Map((await dst.items.bulkGet(all.map(({ a }) => a.line))).flatMap((l) => (l ? [[l.id, l] as const] : [])));
  const good = all.filter(({ a }) => {
    const line = lines.get(a.line);
    if (!line || !alike(line, a.after)) return false;
    if (a.before) lines.set(a.line, a.before); else lines.delete(a.line);
    return true;
  });
  await putBack(src, from, good.flatMap(({ a, copy }) => (copy ? [] : [a.was])));
  const undone = new Set<Arrival>(), inNotion = new Set(dsTo ? [] : (await dst.rows.toCollection().primaryKeys()).map(([, id]) => id));
  await dst.transaction('rw', dst.items, dst.deleted, async () => {
    for (const { a, at } of good) {
      const line = await dst.items.get(a.line);
      if (!line || !alike(line, a.after)) continue; // changed since the look above
      if (!a.before) {
        await drop(dst, line, dsTo);
        if (inNotion.has(a.line)) out.stay = (out.stay ?? 0) + 1;
      } else if (text(a.before) !== text(a.after)) await dst.items.put({ ...a.before, updatedAt: now() }); // a change like any other, for the sync
      await dst.deleted.delete(at);
      undone.add(a);
      out.done.push(a.was.id);
      if (a.before) out.combined++;
    }
  });
  // The others stay on the target. One that came back for it, now or before this was cut off, goes again.
  const rest = all.filter(({ a }) => !undone.has(a));
  out.left = rest.map(({ a }) => a.was);
  const there = new Set((await dst.items.bulkGet(rest.map(({ a }) => a.line))).flatMap((l) => (l ? [l.id] : [])));
  await src.transaction('rw', src.items, src.deleted, async () => {
    for (const { a, copy } of rest) {
      const here = !copy && there.has(a.line) && (await src.items.get(a.was.id));
      if (here && text(here) === text(a.was)) await drop(src, here, dsFrom);
    }
  });
  await dst.deleted.bulkDelete(rest.map(({ at }) => at));
  return out;
}));
