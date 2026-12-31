import './update.css';
import { stayedText } from '../lib/combine';
import { COMBINED, dbOf } from '../lib/db';
import { getList, type List } from '../lib/lists';
import { send, workerIsOld, type Message } from '../lib/messages';
import type { Moved } from '../lib/move';
import { carryOut, mark, ORDER, orders, some, type MoveOrder, type MoveReply, type Order } from '../sinks/transfer';
import { listQuery } from './lists';

/** The worker was stopped before it answered, and its next start goes on. ended: it is done, or a note says what did not go. */
export interface Late { text: string; ended: Promise<void> }
async function goesOn(key: string, { from, ids, copy, undo, combine }: MoveOrder, to: List, lost: unknown): Promise<Moved & { late?: Late }> {
  const order = async () => (await browser.storage.local.get(key))[key] as Order | undefined;
  if (combine && !undo && !(await order())) {
    const did = (await dbOf(from).deleted.get([COMBINED, key]))?.undo; // only the answer was lost, so Undo can still be offered
    if (!did) throw lost;
    return { done: [did.was.id], left: [], by: key };
  }
  // No order: it never began, or it ended and only the answer was lost.
  if (!(await order()) && (copy || undo || (await dbOf(from).items.bulkGet(ids)).some((it) => it))) throw lost;
  const ended = new Promise<void>((done) => {
    const look = async () => { const o = await order(); if (o && !o.said) return; browser.storage.onChanged.removeListener(look); done(); };
    browser.storage.onChanged.addListener(look);
    look();
  });
  browser.runtime.sendMessage({ type: 'version' } satisfies Message).catch(() => {}); // starts the worker
  return { done: [], left: [], by: key, late: { ended, text: undo ? 'OpenCart was interrupted. Undo goes on by itself.' : combine ? 'OpenCart was interrupted. Combining goes on by itself.' : copy ? `OpenCart was interrupted while copying to ${to.name}. It will say what to check.` : `OpenCart was interrupted. The move to ${to.name} goes on by itself.` } };
}

/** Move, copy, combine or undo. The worker does it, so it goes on when this window is closed. unsaved: what is being edited on this page. */
export async function transfer(from: List, to: List, ids: string[], { unsaved, ...o }: { copy?: boolean; fresh?: boolean; undo?: string; combine?: boolean; unsaved?: () => string | undefined } = {}): Promise<Moved & { late?: Late }> {
  const order: MoveOrder = { from: from.id, to: to.id, ids, ...o };
  // The worker from before an update does not know this message. Its sync does not know Undo either, and could trash the row of an item that came back.
  if (await workerIsOld()) return { ...(await carryOut(order, crypto.randomUUID(), (list, req) => send({ type: 'sync', list, ...req }), async () => unsaved?.())), by: '' };
  const key = ORDER + crypto.randomUUID();
  let r: MoveReply;
  try { r = await browser.runtime.sendMessage({ type: 'move', key, order } satisfies Message); if (!r) throw new Error('OpenCart gave no answer.'); } catch (e) { return goesOn(key, order, to, e); }
  // This page says it. When it is closed before anyone can have read that, the worker leaves a note.
  if (r.key) setTimeout(() => browser.storage.local.remove(key).then(mark), 1000);
  if (!r.moved) throw new Error(r.error);
  return r.moved;
}

/** Make these lines into one. Ask equalLines() for the button and whyNot() at the click: both are asked again on what is stored when it happens.
 *  open: an item that is being edited, no: why not, and then nothing was done. Undo: takeBack(list, list, by, false, true). */
export const combine = (list: List, ids: string[], unsaved?: () => string | undefined) => transfer(list, list, ids, { combine: true, unsaved });
/** What it did, for a person. n: how many were ticked. */
export const combinedText = ({ open, no }: Moved, n: number) =>
  open ? `Save or cancel your changes to "${open}" first. Nothing was combined.` : no ? `${no} Nothing was combined.` : `Combined ${n} items into one.`;

/** What did not go although the window that asked was closed. On top of the page until someone has read it. */
export function mountMoveNotes() {
  const box = el('div', '');
  box.dataset.testid = 'move-notes';
  document.body.prepend(box);
  const draw = async () => {
    const all = (await orders()).filter(([, o]) => o.said);
    box.replaceChildren(...all.map(([key, { from, said }]) => {
      const ok = el('button', 'btn secondary', 'OK'), open = el('a', 'btn ghost', 'Open the list');
      ok.type = 'button';
      ok.onclick = async () => { await browser.storage.local.remove(key); await mark(); };
      Object.assign(open, { href: '/list.html' + listQuery(said!.list ?? from), target: '_blank' });
      const note = el('div', 'note bad update asks', el('b', '', said!.title), el('p', '', said!.text), el('div', 'line', ok, open));
      note.setAttribute('role', 'alert');
      note.dataset.testid = 'move-note';
      return note;
    }));
  };
  browser.storage.onChanged.addListener((changes) => { if (Object.keys(changes).some((k) => k.startsWith(ORDER))) draw(); });
  draw();
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...kids: (Node | string)[]) => {
  const e = Object.assign(document.createElement(tag), { className });
  e.append(...kids);
  return e;
};
/** A question on the page. Escape is the safe answer, and the cursor stands on it. show() puts the question where it belongs. */
export function question(testid: string, title: string, text: string | string[], no: string, yes: string, answer: (yes: boolean) => void, { danger = false, extra = [] as HTMLElement[] } = {}) {
  const button = (label: string, cls: string, id: string, a: boolean) => { const b = el('button', 'btn ' + cls, label); b.type = 'button'; b.dataset.testid = testid + id; b.onclick = () => close(a); return b; };
  const close = (a: boolean) => { box.remove(); answer(a); };
  const safe = button(no, 'primary', '-no', false);
  const box = el('div', 'note asks', el('p', '', el('b', '', title)), ...[text].flat().map((t) => el('p', '', t)), el('div', 'line', safe, ...extra, button(yes, danger ? 'danger' : 'secondary', '-yes', true)));
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', title);
  box.dataset.testid = testid;
  box.onkeydown = (e) => { if (e.key === 'Escape') { e.preventDefault(); close(false); } };
  return { el: box, show(put: (box: HTMLElement) => void) { put(box); safe.focus(); } };
}
const them = (n: number) => (n === 1 ? 'it' : 'them');
/** What a move or copy did, for a person. */
export function movedText({ done, left }: Moved, to: List, copy: boolean): string {
  return [...(done.length ? [`${copy ? 'Copied' : 'Moved'} ${done.length} to ${to.name}.`] : []),
    ...(left.length ? [`${some(left)} changed on both lists after a move was interrupted. Look at both before you move ${them(left.length)} again.`] : [])].join(' ');
}
/** Take a move, a copy, a delete or a combine back, and what to say about it. A delete or combine: from and to are the same list. again: Undo can be tried again. ids: what is back. stay: this has to be read. */
export async function takeBack(from: List, to: List, by: string, copy: boolean, combine = false): Promise<{ text: string; ids: string[]; again?: boolean; stay?: boolean; ended?: Promise<void> }> {
  try {
    const { done, left, open, late, stay, no, stayed } = await transfer(from, to, [], { undo: by, ...(combine && { combine }) }), n = done.length, deleted = from.id === to.id;
    if (open) return { text: `Save or cancel your changes to "${open}" on ${to.name} first. Nothing was undone.`, ids: [], again: true, stay: true };
    if (no) return { text: `${no} Nothing was undone.`, ids: [], stay: true };
    if (late) return { text: late.text, ids: [], stay: true, ended: late.ended };
    if (!n && !left.length) return { text: 'There is nothing left to undo.', ids: [] };
    return { ids: copy ? [] : done, stay: !!left.length || !!stay || !!stayed, text: [
      ...(n ? [combine ? `Undone. ${n === 1 ? '1 item is' : `${n} separate items are`} on the list again.` : deleted ? `Undone. ${n} ${n === 1 ? 'is' : 'are'} back.` : copy ? `Undone. ${n === 1 ? 'The copy is' : `${n} copies are`} no longer on ${to.name}.` : `Undone. ${n} ${n === 1 ? 'is' : 'are'} back on ${from.name}.`] : []),
      ...(left.length ? [`Not undone: ${some(left)} ${combine ? 'deleted' : deleted ? 'deleted in Notion' : `changed or removed on ${to.name}`} meanwhile.`] : []),
      ...(stayed ? [stayedText(stayed)] : []),
      ...(stay ? [`${to.name} is not connected to Notion now. If you connect it to the same database again, ${stay === 1 ? 'the item comes' : `${stay} items come`} back there too. Delete ${them(stay)} there then.`] : [])].join(' ') };
  } catch (e) {
    // Nothing can be tried again then, and what was moved there went with the list.
    if (!(await getList(to.id))) return { text: `Could not undo: the list "${to.name}" was removed from this computer, with the items on it.`, ids: [], stay: true };
    return { text: 'Could not undo: ' + ((e as Error).message ?? e) + ' Nothing is lost. Try again.', ids: [], again: true, stay: true };
  }
}
const UNDO_MS = 10_000;
/** A message with Undo in it, for about 10 seconds, and longer while the pointer or the focus is on it. end: what is shown after that. */
export function offerUndo(box: HTMLElement, text: string, undo: () => void, end: () => void) {
  const button = el('button', 'undo', 'Undo');
  button.type = 'button';
  button.dataset.testid = 'undo';
  button.onclick = undo;
  box.replaceChildren(el('span', '', text), ' ', button);
  const look = () => {
    if (!button.isConnected) return; // something else is said by now
    if (box.matches(':hover, :focus-within')) setTimeout(look, 1000);
    else end();
  };
  setTimeout(look, UNDO_MS);
}
