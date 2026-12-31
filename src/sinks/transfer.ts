import { dbOf } from '../lib/db';
import { getList, getLists, known, type ListId } from '../lib/lists';
import type { Message } from '../lib/messages';
import { stayedText } from '../lib/combine';
import { combineItems, moveItems, endUndo, underway, undoDelete, undoMove, type Moved } from '../lib/move';
import { explain } from './notion';
import { requestSync, type SyncRequest } from './sync';

// "Move to…" as the worker does it: it goes on when the window that asked is closed, and nobody is left believing in a move that did not happen.

export interface MoveOrder { from: ListId; to: ListId; ids: string[]; copy?: boolean; /** Saved here a moment ago: nobody can have changed it in Notion. */ fresh?: boolean; /** Take this move back, instead of one. Then there are no ids. When from and to are the same list, it was a delete. */ undo?: string; /** Make these lines of one list into one; from and to are that list. With undo: take that back. */ combine?: boolean }
/** In extension storage until the move has ended and someone was told what did not go. Then with what to say. */
export interface Order extends MoveOrder { said?: { title: string; text: string; /** The list to look at, when it is not the source. */ list?: ListId } }
export const ORDER = 'moveOrder:';
export interface MoveReply { moved?: Moved; error?: string; /** The entry of a move that did not go, or not all of it. Whoever says so deletes it. */ key?: string }

const sleep = (ms: number) => new Promise<undefined>((r) => setTimeout(r, ms));
/** So long a move or Undo waits for Notion. */
const READ_MS = 5000;

/** The move with all that belongs to it. by: its mark, the same when it goes on. unsaved: asked last, right before the move. Gives the name of an item that is being edited. */
export async function carryOut({ from, to, ids, copy, fresh, undo, combine }: MoveOrder, by: string, sync: (list: ListId, req: SyncRequest) => Promise<unknown>, unsaved: (list: ListId, ids: string[]) => Promise<string | undefined>): Promise<Moved> {
  const ask = (list: ListId, req: SyncRequest) => sync(list, req).catch(() => {});
  if (undo && from === to) {
    // What someone changed in Notion on the line that was left must stay.
    if (combine) await Promise.race([ask(from, { full: true }), sleep(READ_MS)]);
    const not = await undoDelete(from, undo, (ids) => unsaved(from, ids));
    if (not) return { done: [], left: [], by: undo, ...not };
    // Only Notion knows whether someone else deleted one of them too. Then it goes again with this, and that has to be said.
    const looked = await Promise.race([ask(from, { full: true }).then(() => true), sleep(READ_MS)]);
    return endUndo(from, undo, !!looked);
  }
  if (undo) {
    // What someone changed there in Notion since the move must stay. No maxAge: the move itself has just read. Offline it goes on after this too.
    await Promise.race([ask(to, {}), sleep(READ_MS)]);
    try { return await undoMove(from, to, undo, (lines) => unsaved(to, lines)); } finally { void ask(from, {}); void ask(to, {}); }
  }
  if (combine) {
    // Someone can have marked one of them as bought, or deleted it. Without an answer it goes on, as a move does.
    await Promise.race([ask(from, { full: true }), sleep(READ_MS)]);
    const r = await combineItems(from, ids, { by, unsaved: (ids) => unsaved(from, ids) });
    if (r.done.length) void ask(from, { ids: r.done });
    return r;
  }
  // What someone changed in Notion since the last read, "bought" above all, should go along. Without an answer it goes on: this works offline too.
  if (!fresh) await Promise.race([ask(from, { maxAge: 10_000 }), sleep(READ_MS)]);
  try {
    const r = await moveItems(from, to, ids, { copy, by, unsaved: (ids) => unsaved(from, ids) });
    if (r.done.length) void ask(to, { ids: r.done });
    return r;
  } finally { if (!copy) void ask(from, {}); }
}

/** Every open page is asked. Only one that has unsaved changes answers. */
const openEdit = (list: ListId, ids: string[]): Promise<string | undefined> =>
  Promise.race([browser.runtime.sendMessage({ type: 'unsaved', list, ids } satisfies Message).then((name) => (typeof name === 'string' ? name : undefined), () => undefined), sleep(1000)]);

/** Those of this worker. All others were cut off. */
const mine = new Set<string>();
export async function runOrder(order: MoveOrder, key = ORDER + crypto.randomUUID()): Promise<MoveReply> {
  mine.add(key);
  await browser.storage.local.set({ [key]: order });
  const reply: MoveReply = {};
  try { reply.moved = await carryOut(order, key, requestSync, openEdit); } catch (e) { reply.error = explain(e); }
  if (reply.moved && !reply.moved.left.length && !reply.moved.open && !reply.moved.no && !reply.moved.stayed) await browser.storage.local.remove(key);
  else {
    reply.key = key;
    // The window that asked says it and deletes the entry. When it is closed, others say it.
    setTimeout(() => { leaveNote(key, order, reply).catch((e) => console.error('OpenCart: move', e)); }, 1500);
  }
  return reply;
}
async function leaveNote(key: string, order: MoveOrder, { moved, error }: MoveReply, cut = false) {
  if (!(await browser.storage.local.get(key))[key]) return;
  const say = async (title: string, text: string, list?: ListId) => { await browser.storage.local.set({ [key]: { ...order, said: { title, text, ...(list && { list }) } } satisfies Order }); await mark(); };
  const from = await getList(order.from), target = await getList(order.to), to = target?.name ?? 'the other list', n = order.ids.length;
  const edit = moved?.open && `You were editing "${moved.open}". Save or cancel that first.`;
  if (order.combine && from && !order.undo) return say(`${n} items were not combined`, edit ?? moved?.no ?? error!, from.id);
  if (order.combine && from) {
    const gone = moved?.left.length ? `${some(moved.left)} deleted meanwhile.` : '', stays = moved?.stayed ? stayedText(moved.stayed) : '';
    return say(gone ? `${some(moved!.left)} not put back` : stays ? 'Combine was undone, but not completely' : 'Combine was not undone', edit ?? moved?.no ?? ([gone, stays].filter(Boolean).join(' ') || error!), from.id);
  }
  if (order.undo && from && order.from === order.to) return say(moved ? `${some(moved.left)} not put back` : 'The delete was not undone', moved ? `${moved.left.length === 1 ? 'It was' : 'They were'} deleted in Notion meanwhile.` : error!, from.id);
  if (order.undo && from && target) return say(`The move to "${to}" was not undone${moved?.done.length ? ' completely' : ''}`,
    moved?.open ? `You were editing "${moved.open}". Save or cancel that first.` : moved ? `${some(moved.left)} changed or removed on "${to}" meanwhile, so nothing was undone there.` : error!, target.id);
  const left = from && !order.undo ? (await dbOf(from.id).items.bulkGet(order.ids)).filter((x) => !!x) : [];
  if (!from || !left.length) return browser.storage.local.remove(key);
  const one = left.length === 1, did = order.copy ? 'copied' : 'moved', count = moved?.left.length || left.length;
  // cut: Chrome stopped the worker during a copy.
  const maybe = order.copy ? cut : !!target && (await underway(from.id, target.id, left.map((it) => it.id)));
  const why = moved?.open ? `You were editing "${moved.open}". Save or cancel that first.` : moved ? `Changed on both lists after the move was interrupted. Look at "${to}" before you move ${one ? 'it' : 'them'} again.` : error!;
  const title = maybe ? `${order.copy ? 'Copying' : 'Moving'} ${one && n === 1 ? `"${left[0]!.name}"` : `${n} items`} to "${to}" was not finished` : one && n === 1 ? `"${left[0]!.name}" was not ${did} to "${to}"` : `${count} of ${n} items ${count === 1 ? 'was' : 'were'} not ${did} to "${to}"`;
  await say(title, why + (maybe ? ` ${one ? 'It' : 'Some'} may already be on "${to}". Look there first.` : '') + (order.copy ? '' : ` ${one ? 'It is' : 'They are'} still on "${from.name}".`));
}
/** '"Desk lamp" was' or '3 items were'. */
export const some = (items: { name: string }[]) => (items.length === 1 ? `"${items[0]!.name}" was` : `${items.length} items were`);
/** All that are kept. Those of a list that is gone go too. */
export async function orders(): Promise<[string, Order][]> {
  const all = Object.entries(await browser.storage.local.get(null)).filter(([k]) => k.startsWith(ORDER)) as [string, Order][], lists = await getLists();
  const gone = all.filter(([, o]) => !lists.some((l) => l.id === o.from));
  if (gone.length) await browser.storage.local.remove(gone.map(([k]) => k));
  return all.filter((x) => !gone.includes(x));
}
/** "!" on the button of OpenCart, as long as there is something to say. */
export async function mark() {
  const some = (await orders()).some(([, o]) => o.said);
  if (some) await browser.action.setBadgeBackgroundColor({ color: '#a5160f' });
  await browser.action.setBadgeText({ text: some ? '!' : '' });
}
/** With each start of the worker. A move or an undo is finished: trying again never does anything twice. A copy may be done already, so a person has to look. */
export async function resumeOrders(): Promise<void> {
  for (const [key, order] of await orders()) {
    if (mine.has(key) || order.said) continue;
    if (order.copy) await leaveNote(key, order, { error: 'Chrome stopped OpenCart meanwhile.' }, true);
    else await runOrder(order, key);
  }
  await mark();
}
