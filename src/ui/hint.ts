import './hint.css';
import { h } from './h';
import { HINTS, type Hint } from './hint-text';

// A short text beside a button that says what it does: after a moment under the pointer, and at once when the keyboard gets there.
// The price history (history.ts) is a box of its own, because it can be scrolled and pointed at.

const WAIT = 350, EDGE = 8, GAP = 6;
const hints = new WeakMap<HTMLElement, Hint | null>(), boxes = new Map<Hint, HTMLElement>();
let on: { button: HTMLElement; box: HTMLElement } | null = null;
/** Clicked, or closed with Escape: it stays away until the pointer and the focus have left. */
let done: HTMLElement | null = null;
let waiting: HTMLElement | null = null, timer = 0;

const focused = (b: HTMLElement) => b.matches(':focus-visible');

/** One box for each text, always in the page, so that a screen reader reads it with the button also while it is hidden. */
function boxOf(hint: Hint) {
  let box = boxes.get(hint);
  if (!box) boxes.set(hint, box = h('div', { class: 'hint', id: 'hint-' + hint, role: 'tooltip', hidden: true, 'data-testid': 'hint' }, HINTS[hint]));
  if (!box.isConnected) document.body.append(box);
  return box;
}

/** Below the button, or above it when there is no room, and inside the page: Chrome can make the window of a long popup wider than that. */
function place() {
  if (!on) return;
  const { button, box } = on, b = button.getBoundingClientRect();
  if (!button.checkVisibility({ visibilityProperty: true }) || b.bottom < 0 || b.top > innerHeight) return hide();
  const height = box.offsetHeight, below = b.bottom + GAP, fits = below + height <= innerHeight - EDGE || b.top - GAP - height < EDGE;
  box.style.left = Math.max(EDGE, Math.min(b.left, document.body.getBoundingClientRect().right - box.offsetWidth - EDGE)) + 'px';
  box.style.top = (fits ? below : b.top - GAP - height) + 'px';
}
/** While it is open it stays with its button, whatever is scrolled or drawn again. */
const follow = () => { place(); if (on) requestAnimationFrame(follow); };
const onKey = (e: KeyboardEvent) => {
  if (e.key !== 'Escape' || !on) return;
  // Only this closes: not the manual, a menu or the search.
  e.preventDefault();
  e.stopPropagation();
  done = on.button;
  hide();
};
function stopWaiting() { clearTimeout(timer); waiting = null; }
function show(button: HTMLElement) {
  stopWaiting();
  const hint = hints.get(button);
  if (on?.button === button || !hint) return;
  hide();
  on = { button, box: boxOf(hint) };
  on.box.hidden = false;
  document.addEventListener('keydown', onKey, true);
  follow();
}
function hide() {
  if (on) on.box.hidden = true;
  on = null;
  document.removeEventListener('keydown', onKey, true);
}

function listen(b: HTMLElement) {
  // Not when it only comes to lie under a pointer that rests, as after a click that takes a row away.
  b.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch' || on?.button === b || done === b || waiting === b) return;
    stopWaiting();
    waiting = b;
    timer = window.setTimeout(() => { waiting = null; if (b.matches(':hover')) show(b); }, WAIT);
  });
  b.addEventListener('pointerleave', () => {
    if (waiting === b) stopWaiting();
    if (focused(b)) return;
    if (done === b) done = null;
    if (on?.button === b) hide();
  });
  b.addEventListener('focus', () => { if (done !== b && focused(b)) show(b); });
  b.addEventListener('blur', () => {
    if (b.matches(':hover')) return;
    if (done === b) done = null;
    if (on?.button === b) hide();
  });
  for (const type of ['pointerdown', 'click']) b.addEventListener(type, () => { stopWaiting(); done = b; if (on?.button === b) hide(); });
}

/** Give this button its hint, or another one when it does something else now. null: none. What else describes the button stays. */
export function hint<T extends HTMLElement>(button: T, now: Hint | null): T {
  const before = hints.get(button);
  if (before === undefined) listen(button);
  hints.set(button, now);
  const ids = (button.getAttribute('aria-describedby') ?? '').split(' ').filter((id) => id && !id.startsWith('hint-'));
  if (now) ids.push(boxOf(now).id);
  if (ids.length) button.setAttribute('aria-describedby', ids.join(' ')); else button.removeAttribute('aria-describedby');
  if (on?.button === button && before !== now) { hide(); show(button); }
  return button;
}
