import { getConfig, settleClash } from '../sinks/notion';
import { alike } from '../sinks/rows';
import { queue } from '../sinks/sync';
import { combineLines, splitLine, whyNot, type Stayed } from './combine';
import { COMBINED, dbOf, deleteItems, KEEP_MS, REMOVED, type OpenCartDB } from './db';
import { known, locked, type ListId } from './lists';
import { noteImported } from './names';
import type { Item } from './schema';

// Moving and copying items to another list. Two databases cannot change in one step, so the target is written first and the source deleted
// after it: whatever stops in between, an item is on one of the lists or on both, never on none.

/** What became of one item on the target. Stored there in the same step as the line itself, so a move that was cut off knows for certain
 *  whether it is there already, and Undo knows what to put back. */
export interface Arrival {
  /** The item as it was taken from the source. */
  was: Item;
  /** The id of its line on the target. */
  line: string;
  /** This very line was there already: as it was before. OpenCart up to 1.9.0 also put equal lines together. */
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
  /** The ids on the list where the items are now. */
  done: string[];
  /** Not done. A move: changed on both lists after it was cut off. Undo: changed or gone on the target meanwhile. */
  left: Item[];
  /** The name of one that is being edited. Then nothing was done. */
  open?: string;
  /** For undoMove. Empty: it cannot be undone. */
  by: string;
  /** Undo: so many lines went from the target only on this computer, because it is not connected now. Their rows are still in its Notion database. */
  stay?: number;
  /** Combine and its Undo: why nothing was done, for a person. */
  no?: string;
  /** Undo of Combine: what someone had changed on the line since. */
  stayed?: Stayed;
}
type Unsaved = (ids: string[]) => Promise<string | undefined>;

const text = (it: Item) => JSON.stringify(it);
const now = () => new Date().toISOString();
const target = async (list: ListId) => { const c = await getConfig(list); return c?.token ? c.dataSourceId : undefined; };
/** Delete a line inside a transaction, with the note that takes its row out of Notion. */
async function drop(db: OpenCartDB, id: string, ds: string | undefined) {
  await db.items.delete(id);
  if (ds && !(await db.deleted.get([ds, id]))) await db.deleted.put({ ds, id }); // else: asked for already, and "sent" must stay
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
 *  no stored copy of a row, and no colours. Each item stays a line of its own, also when the target has an equal one.
 *  by: the same one again when a move goes on. unsaved: asked when the move begins. */
export const moveItems = (from: ListId, to: ListId, ids: string[], { copy = false, by = crypto.randomUUID() as string, unsaved }: { copy?: boolean; by?: string; unsaved?: Unsaved } = {}): Promise<Moved> => settleClash().then(() => locked('items', async () => {
  // settleClash: a first list that wrongly has the database of another one loses it before, or the deletes would be meant for the other's rows.
  if (from === to) throw new Error('This is the same list.');
  const src = dbOf(await known(from)), dst = dbOf(await known(to)), key = arrivals(from, copy);
  const out: Moved = { done: [], left: [], by }, open = await unsaved?.(ids);
  if (open) return { ...out, open };
  let n = Date.now() * 1000;
  await dst.deleted.filter((d) => !!d.arrival?.done && d.arrival.n < (Date.now() - KEEP_MS) * 1000).delete();
  if (!copy) await readJournal(from, to, src, dst, by);
  const count = (a: Arrival) => { out.done.push(a.line); };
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
          // Edited here after it was put there. If it was edited there too, or OpenCart had put it into another line, neither may win in silence.
          if (a.before || !alike(line, a.after)) {
            out.left.push(it);
            await dst.deleted.delete([key, it.id]);
            continue;
          }
        }
        // With the same id it is the very same line: the first list can hold those of another one (decision 106).
        const twin = await dst.items.get(it.id), before = twin && alike(twin, it) ? twin : undefined, id = line?.id ?? before?.id ?? fresh.get(it.id)!;
        const after = line || !before ? { ...it, id } : before;
        if (after !== before) await dst.items.put(after);
        const arrival: Arrival = { was: it, line: id, ...(after === before && { before }), after, by, n: n++, ...(copy && { done: true }) };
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
        else if (here) await drop(src, it.id, ds); // else: deleted meanwhile, and with a note for Notion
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

/** A line that came back from Notion, with what Notion does not know of it: its price history, and when and by whom it was first saved. */
function withPast(here: Item, was: Item): Item {
  const points = new Map([...was.priceHistory, ...here.priceHistory].map((p) => [JSON.stringify([p.price, p.currency ?? here.currency, p.at, p.by]), p]));
  return { ...here, priceHistory: [...points.values()].sort((a, b) => a.at.localeCompare(b.at)), createdAt: was.createdAt, addedBy: was.addedBy, ...(was.orders && { orders: was.orders }), updatedAt: now() };
}

/** Items come back on their list as they were, however far the sync got. The item keeps its row, and what is known about it, so an edit that was not
 *  sent yet stays one, and what others changed is seen. When the row was asked to go, the note stays: the sync then takes it out of the trash.
 *  Queued first, for an item whose row is not known: then what is newer here counts, whenever the next sync succeeds. More: runs in the same step. */
async function putBack(db: OpenCartDB, list: ListId, items: Item[], more?: () => Promise<unknown>) {
  const ids = new Set(items.map((it) => it.id));
  await queue(list, [...ids]);
  await db.transaction('rw', db.items, db.deleted, async () => {
    const there = await db.items.bulkGet(items.map((it) => it.id));
    for (const [i, it] of items.entries()) {
      const here = there[i];
      if (!here || (more && alike(here, it))) await db.items.put(it);
      else if (more) await db.items.put(withPast(here, it)); // back from Notion meanwhile, with changes but without its price history
    }
    // Of any Notion database: the list can have been disconnected meanwhile.
    await db.deleted.filter((d) => ids.has(d.id) && !d.sent && !d.arrival && !d.undo).delete();
    await more?.();
  });
}

/** Make equal lines into one: the oldest gets what the others add, and they go as with a delete. One transaction, so it happened completely or not at all,
 *  and its note says so to whoever goes on after an interruption: quantities are never added twice. All is looked at again here, on what is stored now. */
export const combineItems = (list: ListId, ids: string[], { by = crypto.randomUUID() as string, unsaved }: { by?: string; unsaved?: Unsaved } = {}): Promise<Moved> => settleClash().then(() => locked('items', async () => {
  const db = dbOf(await known(list)), all = [...new Set(ids)], out: Moved = { done: [], left: [], by };
  const before = async (): Promise<Moved | undefined> => { const d = await db.deleted.get([COMBINED, by]); return d && { ...out, done: [d.undo!.was.id] }; };
  const did = await before(), open = did ? undefined : await unsaved?.(all);
  if (did || open) return did ?? { ...out, open };
  const ds = await target(list);
  return db.transaction('rw', db.items, db.deleted, db.rows, async () => {
    const items = (await db.items.bulkGet(all)).filter((x): x is Item => !!x);
    // Not the rest of them: the button said how many.
    const no = items.length < all.length ? 'Some of these items are no longer on this list.' : whyNot(items);
    if (no) return (await before()) ?? { ...out, no };
    const after = combineLines(items, now()), was = items.find((it) => it.id === after.id)!;
    const others = all.filter((id) => id !== was.id);
    await deleteItems(others, ds, db, by);
    // Also for the databases this list was with before. Else these lines come back from there beside the sum, when it is connected to one of them again.
    for (const other of (await db.rows.orderBy('ds').uniqueKeys()) as string[]) if (other !== ds) for (const id of others) {
      const at: [string, string] = [other, id], row = await db.rows.get(at);
      if (row && !row.trashed && !(await db.deleted.get(at))) await db.deleted.put({ ds: other, id, away: true });
    }
    await db.items.put(after);
    await db.deleted.put({ ds: COMBINED, id: by, undo: { was, by, at: Date.now(), after } });
    return { ...out, done: [was.id] };
  });
}));

/** A line that others were combined into is gone, and maybe only to another list or into another line. Then its quantity went along, so the others must
 *  not come back. Of another computer only the trashed row is seen, never why. So it counts as gone for good only when it was deleted right here. */
async function wentOn(db: OpenCartDB, id: string, at: number): Promise<boolean> {
  if (await db.items.get(id)) return false;
  const gone = (await db.deleted.get([REMOVED, id]))?.undo;
  // back: it had come back since, and went again without a note. theirs: someone else was faster.
  if (!gone || gone.at < at || gone.back || gone.theirs) return true;
  const into = (await db.deleted.get([COMBINED, gone.by]))?.undo;
  return !!into && !into.back;
}

const removed = (db: OpenCartDB, by: string) => db.deleted.where('ds').equals(REMOVED).filter((d) => d.undo!.by === by).toArray();
/** Take a delete back, but not what someone else had deleted in Notion before. After Combine that comes back too: its quantity is taken off the sum here. The notes stay until endUndo, so an interrupted Undo still knows what it was about.
 *  Combine is a delete too. The line that was left then gets its old values back in the same step, so no quantity is ever on two lines. Gives why nothing was done. */
export const undoDelete = (list: ListId, by: string, unsaved?: Unsaved): Promise<Pick<Moved, 'open' | 'no'> | undefined> => settleClash().then(() => locked('items', async () => {
  const db = dbOf(await known(list)), note = await db.deleted.get([COMBINED, by]), one = note?.undo?.back ? undefined : note?.undo;
  const notes = (await removed(db, by)).filter((d) => !d.undo!.back && (one || !d.undo!.theirs));
  if (one) {
    const open = await unsaved?.([one.was.id]);
    if (open) return { open };
    if (await wentOn(db, one.was.id, one.at)) return { no: `"${one.was.name}" was deleted, moved or combined elsewhere meanwhile.` };
    await queue(list, [one.was.id]);
  }
  if (notes.length || one) await putBack(db, list, notes.map((d) => d.undo!.was), async () => {
    await db.deleted.bulkPut(notes.map((d) => ({ ...d, undo: { ...d.undo!, back: true as const } })));
    if (!one) return;
    const { was, after, at } = one, here = await db.items.get(was.id), split = here && splitLine(here, was, after!);
    if (split) await db.items.put({ ...split.item, updatedAt: now() }); // a change like any other, for the sync
    // Deleted here since. Undo of that delete must not bring the sum back.
    const before = here ? undefined : await db.deleted.get([REMOVED, was.id]), gone = before && before.undo!.at >= at ? before : undefined;
    if (gone) await db.deleted.put({ ...gone, undo: { ...gone.undo!, was: splitLine(gone.undo!.was, was, after!).item } });
    // Marked as bought means that all the pieces were. Back as still to buy, the others would be bought twice. One that got a status of its own keeps it.
    const last = here ?? gone?.undo!.was, status = last && last.status !== after!.status ? last.status : undefined;
    if (status) for (const d of notes) {
      const it = await db.items.get(d.id);
      if (it?.status === d.undo!.was.status) await db.items.put({ ...it, status, updatedAt: now() });
    }
    const stayed = split?.stayed.filter((w) => w !== 'status');
    await db.deleted.put({ ...note!, undo: { ...one, back: true, ...(stayed?.length && { stayed }), ...(status && { status }) } });
  });
}));
/** After a look at Notion, or without one (looked: false): what is back, and what went again because someone else deleted it. One that was deleted here once more has another mark and is neither. */
export async function endUndo(list: ListId, by: string, looked: boolean): Promise<Moved> {
  const db = dbOf(await known(list));
  return db.transaction('rw', db.items, db.deleted, async () => {
    const one = (await db.deleted.get([COMBINED, by]))?.undo, kept = one && (await db.items.get(one.was.id));
    const notes = await removed(db, by), there = await db.items.bulkGet(notes.map((d) => d.id)), done = notes.filter((_, i) => there[i]).map((d) => d.id);
    // The others stay for an hour: they still have to be said when the worker stops now. So do all when nobody has looked yet.
    if (looked) await db.deleted.bulkDelete(done.map((id) => [REMOVED, id] as [string, string]));
    const left = notes.filter((_, i) => !there[i]).map((d) => d.undo!.was);
    if (!one) return { done, left, by };
    if (looked && kept && !left.length) await db.deleted.delete([COMBINED, by]);
    return { done: [...(kept ? [kept.id] : []), ...done], left: [...(kept ? [] : [one.was]), ...left], by, ...(((kept && one.stayed) || one.status) && { stayed: { name: (kept ?? one.was).name, what: (kept && one.stayed) || [], ...(one.status && { status: one.status }) } }) };
  });
}

/** Take a move or copy back: the items on the source as they were, and the target as it was before. The source is written first, for the same
 *  reason as above. Only for lines that are still as the move left them: what someone changed there since stays, and is given back in "left".
 *  How far the sync got does not matter, see putBack. */
export const undoMove = (from: ListId, to: ListId, by: string, unsaved?: Unsaved): Promise<Moved> => settleClash().then(() => locked('items', async () => {
  const src = dbOf(await known(from)), dst = dbOf(await known(to)), out: Moved = { done: [], left: [], by };
  // The last step first: OpenCart up to 1.9.0 could put two items into one line.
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
        await drop(dst, a.line, dsTo);
        if (inNotion.has(a.line)) out.stay = (out.stay ?? 0) + 1;
      } else if (text(a.before) !== text(a.after)) await dst.items.put({ ...a.before, updatedAt: now() }); // a change like any other, for the sync
      await dst.deleted.delete(at);
      undone.add(a);
      out.done.push(a.was.id);
    }
  });
  // The others stay on the target. One that came back for it, now or before this was cut off, goes again.
  const rest = all.filter(({ a }) => !undone.has(a));
  out.left = rest.map(({ a }) => a.was);
  const there = new Set((await dst.items.bulkGet(rest.map(({ a }) => a.line))).flatMap((l) => (l ? [l.id] : [])));
  await src.transaction('rw', src.items, src.deleted, async () => {
    for (const { a, copy } of rest) {
      const here = !copy && there.has(a.line) && (await src.items.get(a.was.id));
      if (here && text(here) === text(a.was)) await drop(src, here.id, dsFrom);
    }
  });
  await dst.deleted.bulkDelete(rest.map(({ at }) => at));
  return out;
}));
