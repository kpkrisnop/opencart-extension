import './to-sort.css';
import { getLists, type ListId } from '../lib/lists';
import { send } from '../lib/messages';
import { confirmPurchases, effect, ignorePurchase, matchPurchases, putBackPurchase, removePurchase, undoPurchase, type Part, type Purchase, type PurchaseMatch, type Suggestion } from '../lib/purchases';
import type { Item } from '../lib/schema';
import { variantText } from '../lib/variants';
import { h, swap } from './h';
import { hint } from './hint';
import { icon } from './icons';
import { itemRow, picture } from './item-row';
import { price } from './label';
import { day, emptyFilters, filterItems } from './logic';
import { picker, type Picker } from './picker';
import { aboutText, awayText, doneText, leftText, lineText, NEWER, newPrice, orderText, reasonText, resultText, undoneText } from './sort-words';

// The page To sort: on the left what was bought, on the right what that does to the list. Only a click on Confirm changes the list.

/** So many suggestions are shown in a row, and lines in a search. */
const SOME = 4, FOUND = 8;
const round = (n: number) => +n.toFixed(3);

export interface SortOptions {
  list: ListId;
  /** The names in use on the list. */
  names(): { tags: string[]; projects: string[] };
  /** The short answer to a click. */
  tell(text: string, undo?: () => void): void;
  /** Read the list and the purchases again now, and draw. */
  reload(): Promise<void>;
}

/** One part of what a person chose. Its fields are made once, so what was typed stays, whatever is drawn again. */
interface PartBox { /** null: a line of its own. */ line: string | null; qty: HTMLInputElement; /** By hand, not filled in from the rest. */ typed: boolean; project?: Picker; tags?: Picker; el: HTMLElement; draw(part: Part, line: Item | null, s: Suggestion | undefined, split: boolean, total: number): void }

/** The latest news first, and what is on its way before that. One order stays together. */
export const inOrder = (a: Purchase, b: Purchase) => (b.orderSeen ?? '9').localeCompare(a.orderSeen ?? '9') || a.orderId.localeCompare(b.orderId) || a.name.localeCompare(b.name) || a.row - b.row || a.id.localeCompare(b.id);

export function mountToSort(o: SortOptions) {
  let items: Item[] = [], purchases: Purchase[] = [], waiting: Purchase[] = [], busy = false, uid = 0;
  const rows = new Map<string, ReturnType<typeof makeRow>>();
  const shown = () => waiting.map((p) => rows.get(p.id)!);

  const pictureOf = (p: Purchase) => h('span', { class: 'pic' }, picture(p.image));
  /** What stands under a line: the result of a click, the new price, and small, why this line. seen: the line when it is its turn. qty: null when nobody knows it yet. */
  const outcome = (p: Purchase, line: Item | null, seen: Item | null, qty: number | null, s: Suggestion | undefined, testid: string, ...more: string[]) => {
    const cost = newPrice(line, p), late = line && p.orderSeen && line.createdAt > p.orderSeen, why = [s && reasonText(s), ...more].filter(Boolean).join(' · ');
    return [qty !== null && h('span', { class: 'does', 'data-testid': testid }, h('b', {}, qty > 0 ? resultText(seen, qty) : 'How many?'),
      cost && h('span', { class: 'cost', 'data-testid': 'new-price' }, cost[0], h('span', { 'aria-hidden': 'true' }, ' → '), h('span', { class: 'vh' }, ' becomes '), cost[1])),
    late && h('span', { class: 'late' }, NEWER), why && h('span', { class: 'help' }, why)].filter((x): x is HTMLSpanElement => !!x);
  };
  const nameOf = (p: Purchase) => p.name || 'Without a name';

  // ---- One purchase

  function makeRow(p: Purchase) {
    const id = 'sort-' + ++uid;
    /** What the person chose. undefined: nothing yet, so a line can be filled in. */
    let chosen: PartBox[] | undefined, split = false, finding = false;
    /** The part that is filled in, kept so that it is the same one at the next drawing. */
    let auto: PartBox | undefined;
    /** What stands in the row now, and what the button does with it. */
    let boxes: PartBox[] = [], m: PurchaseMatch | undefined, ready = false;
    /** How many a line gets that is chosen now. null: not known before all parts have a quantity. */
    let next: number | null = p.qty;
    let ticked = '', note = '';

    /** Something was done in this row: what was ticked before is not what stands here now. */
    const act = (fn: () => void) => { ticked = note = ''; fn(); draw(); };
    const number = (b: PartBox) => (split ? Number(b.qty.value) : p.qty);

    function partBox(line: string | null): PartBox {
      const what = h('div', { class: 'what' }), does = h('div', { class: 'outcome', id: `${id}-does-${++uid}` });
      const qty = h('input', { class: 'field', type: 'number', min: 0, step: 'any', 'aria-label': 'How many for this part', 'data-testid': 'part-qty', oninput: () => act(() => {
        b.typed = true;
        // With two parts the other one is the rest, unless it was typed too.
        const other = boxes.length === 2 ? boxes.find((x) => x !== b)! : undefined, rest = round(p.qty - Number(qty.value));
        if (other && !other.typed && qty.value) other.qty.value = rest > 0 ? String(rest) : '';
      }) });
      const count = h('label', { class: 'count' }, qty, h('span', {}));
      const out = h('button', { type: 'button', class: 'x', 'aria-label': 'Take this part out', title: 'Take this part out', 'data-testid': 'part-remove', onclick: () => { act(() => { chosen = boxes.filter((x) => x !== b); }); focusIn(); } }, icon('close'));
      const own = line === null ? {
        project: picker({ kind: 'projects', multi: false, create: true, label: 'Project', caption: 'Project', testid: 'new-project', placeholder: 'no project', options: () => o.names().projects }),
        tags: picker({ kind: 'tags', multi: true, create: true, label: 'Tags', caption: 'Tags', testid: 'new-tags', placeholder: 'add a tag', options: () => o.names().tags }),
      } : {};
      let as = '', row = '';
      const b: PartBox = { line, qty, typed: false, ...own, el: h('div', { class: 'part', 'data-testid': 'part' }, what, h('div', { class: 'under' }, count, does, out), own.project && h('div', { class: 'own' }, own.project.el, own.tags!.el)),
        draw(part, seen, s, split, total) {
          count.hidden = out.hidden = !split;
          count.lastElementChild!.textContent = 'of ' + total;
          const now = JSON.stringify([part, seen, s?.reason]), it = part.line, line = JSON.stringify(it);
          if (now === as) return;
          as = now;
          // Not at every key in the field for the quantity: the picture would load again.
          if (line !== row) what.replaceChildren(it ? itemRow(it) : h('b', {}, 'Separate purchase'));
          row = line;
          does.replaceChildren(...outcome(p, it, seen, part.qty, s, 'result'));
        } };
      return b;
    }

    /** Put this in the row. In a split it is one more part, with what is left. */
    function choose(line: string | null) {
      act(() => {
        const b = partBox(line);
        if (split) { const rest = round(p.qty - boxes.reduce((n, x) => n + Number(x.qty.value), 0)); if (rest > 0 && boxes.every((x) => x.qty.value)) b.qty.value = String(rest); }
        chosen = split ? [...boxes, b] : [b];
        finding = false;
        search.value = '';
      });
      focusIn(); // not in the field for the project: its menu would lie over the button
    }
    /** To what comes next in this row: a quantity, the button, or the first thing that can be chosen. */
    function focusIn() {
      const empty = boxes.find((b) => split && !b.qty.value);
      (empty?.qty ?? (ready ? go : el.querySelector<HTMLElement>('.options .option') ?? find)).focus({ preventScroll: true });
      el.scrollIntoView({ block: 'nearest' });
    }

    /** A line to choose: all of it is one button. It is the same button as long as it says the same, so the focus stays. */
    function chooser(box: HTMLElement) {
      const made = new Map<string, { as: string; el: HTMLElement }>();
      return (all: { line: Item; s?: Suggestion }[]) => swap(box, ...all.map(({ line: it, s }) => {
        const as = JSON.stringify([it, s?.reason, s?.left, next]), old = made.get(it.id);
        if (old?.as === as) return old.el;
        const taken = s && s.left < it.qty && it.status !== 'bought' ? (s.left > 0 ? `A row above takes ${round(it.qty - s.left)} of it` : 'A row above takes it') : '';
        const says = `${id}-says-${++uid}`;
        const option = h('button', { type: 'button', class: 'option', 'aria-label': lineText(it), 'aria-describedby': says, 'data-testid': 'option', 'data-line': it.id, onclick: () => choose(it.id) },
          itemRow(it), h('span', { class: 'outcome', id: says }, ...outcome(p, it, it, next, s, 'option-result', taken, 'on your list since ' + day(it.createdAt))));
        const had = old?.el.contains(document.activeElement);
        old?.el.replaceWith(option);
        if (had) option.focus({ preventScroll: true });
        made.set(it.id, { as, el: option });
        return option;
      }));
    }

    const tick = h('input', { type: 'checkbox', 'aria-label': 'Tick ' + nameOf(p), 'aria-describedby': id + '-said', 'data-testid': 'sort-tick', onchange: () => { note = ''; ticked = tick.checked ? standsFor() : ''; draw(); } });
    const partsBox = h('div', { class: 'parts' }), ask = h('p', { class: 'ask', 'data-testid': 'sort-ask' }), options = h('div', { class: 'options', role: 'group', 'aria-label': 'Lines on your list that may fit' }), drawOptions = chooser(options);
    const search = h('input', { type: 'search', class: 'field', placeholder: 'Search your list', 'aria-label': 'Search your list', 'data-testid': 'line-search', oninput: () => drawFound() });
    const found = h('div', { class: 'options', role: 'group', 'aria-label': 'Lines found' }), drawOptionsFound = chooser(found), more = h('p', { class: 'help', role: 'status' });
    const finder = h('div', { class: 'finder', 'data-testid': 'finder', onkeydown: (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); finding = false; draw(); find.focus(); } } }, search, found, more);
    const said = h('p', { class: 'said', id: id + '-said', role: 'status', 'data-testid': 'sort-note' });
    const go = h('button', { type: 'button', class: 'btn primary', 'data-testid': 'confirm', onclick: (e: MouseEvent) => { if (e.detail < 2) confirm([row]); } }, 'Confirm'); // the second click of a double click would land on the next row
    const ghost = (testid: string, text: string, click: () => void, cls = '') => h('button', { type: 'button', class: 'btn ghost' + cls, 'data-testid': testid, onclick: (e: MouseEvent) => { if (e.detail < 2) click(); } }, text);
    const find = ghost('choose-line', 'Choose another line', () => { finding = !finding; draw(); if (finding) search.focus(); });
    const apart = ghost('separate', 'Separate purchase', () => choose(null));
    const cut = ghost('split', 'Split', () => {
      act(() => {
        split = !split;
        if (!split) { chosen = boxes.slice(0, 1); for (const b of chosen) { b.typed = false; b.qty.value = ''; } return; }
        chosen = boxes;
        // As many as the line has, when that is less. Else only the person knows.
        const line = items.find((it) => it.id === boxes[0]?.line);
        for (const b of chosen) b.qty.value = line && line.status !== 'bought' && line.qty > 0 && line.qty < p.qty ? String(line.qty) : '';
      });
      if (split) boxes[0]!.qty.focus(); else cut.focus();
    });
    const leave = ghost('ignore', 'Ignore', () => without(row, ignorePurchase, 'Ignored. Nothing on your list changed.', () => back(p.id)));
    const forget = ghost('remove', 'Remove', () => without(row, removePurchase, 'Removed. The popup offers it again on the page of your orders.'));
    hint(leave, 'ignore');
    hint(forget, 'remove');
    const choice = variantText(p.variants);
    const el = h('div', { class: 'purchase', role: 'group', 'aria-label': nameOf(p), tabindex: -1, 'data-testid': 'purchase', 'data-id': p.id },
      h('div', { class: 'tickbox' }, tick),
      h('div', { class: 'bought' }, pictureOf(p), h('div', { class: 'about' }, h('div', { class: 'title' }, nameOf(p)), choice && h('div', { class: 'choice' }, choice),
        h('div', { class: 'worth' }, h('span', { class: 'num' }, '×' + p.qty), h('span', { class: 'label' }, price(p.price, p.currency, 8))),
        h('div', { class: 'help' }, aboutText(p)), h('div', { class: 'help', 'data-testid': 'order' }, orderText(p)))),
      h('div', { class: 'decide' }, said, partsBox, ask, options, finder, h('div', { class: 'acts' }, go, find, apart, cut, h('span', { class: 'rest' }, leave, forget))));

    const drawFound = () => {
      if (!finding) return;
      const q = search.value.trim(), used = new Set(split ? boxes.map((b) => b.line) : []), first = q ? [] : m!.suggestions.map((s) => s.line);
      const all = [...first, ...filterItems(items, { ...emptyFilters(), q }).filter((it) => !first.includes(it))].filter((it) => !used.has(it.id));
      drawOptionsFound(all.slice(0, FOUND).map((line) => ({ line, s: m!.suggestions.find((s) => s.line.id === line.id) })));
      const text = all.length ? (all.length > FOUND ? `${all.length - FOUND} more. Type a word to find one.` : '') : items.length ? 'No line fits these words.' : 'Your list is empty.';
      if (more.textContent !== text) more.textContent = text;
    };
    const parts = (): Part[] => boxes.flatMap((b): Part[] => {
      const qty = number(b), line = items.find((it) => it.id === b.line);
      return b.line === null ? [{ line: null, qty, project: b.project!.get()[0] ?? null, tags: b.tags!.get() }] : line ? [{ line, qty }] : [];
    });
    /** What the tick is about. When it is something else later, the tick is gone. */
    const standsFor = () => JSON.stringify([parts().map(({ line, qty }) => [line && [line.id, line.name, line.variants, line.qty, line.status, line.price, line.currency, line.project], qty])]);

    const row = {
      p, el, parts,
      get ticked() { return !!ticked; },
      get touched() { return !!chosen; },
      /** Shown in the row until something is done there. */
      say(text: string) { note = text; ticked = ''; },
      /** What matchPurchases has to know. A line that is gone from the list cannot be meant any more. */
      chosen(): Part[] | undefined {
        if (!chosen) return;
        const here = chosen.filter((b) => b.line === null || items.some((it) => it.id === b.line));
        if (here.length < chosen.length) { chosen = here.length ? here : undefined; row.say('The line you chose is no longer on your list.'); if (!chosen) split = false; }
        boxes = chosen ?? [];
        return chosen && parts().map((x) => ({ ...x, qty: x.qty > 0 ? x.qty : 0 }));
      },
      /** seen: the lines as the ticked rows above leave them. */
      draw(match: PurchaseMatch, seen: Map<string, Item>) {
        m = match;
        const filled = m.filled ? m.parts[0]!.line!.id : undefined;
        if (filled && auto?.line !== filled) auto = partBox(filled);
        boxes = chosen ?? (filled ? [auto!] : []);
        const now = parts(), left = split && boxes.some((b) => !(Number(b.qty.value) > 0)) ? null : round(p.qty - now.reduce((n, x) => n + x.qty, 0));
        ready = boxes.length > 0 && left === 0;
        if (ticked && (!ready || ticked !== standsFor())) row.say('The line on your list changed, so the tick was taken off. Look at it again.');
        next = !split ? p.qty : left !== null && left > 0 ? left : null;
        const above = now.filter((x) => x.line && seen.has(x.line.id));
        if (ticked && above.some((x) => seen.get(x.line!.id)!.status !== x.line!.status)) row.say('A ticked row above takes this line. Confirm that one first, or choose another line here.');
        const together = !!ticked && above.length > 0;
        boxes.forEach((b, i) => b.draw(now[i]!, now[i]!.line && ((ticked && seen.get(now[i]!.line!.id)) || now[i]!.line), m!.suggestions.find((s) => s.line.id === b.line), split, p.qty));
        if (ticked) for (const { line, qty } of now) if (line && line.status !== 'bought') {
          const at = seen.get(line.id) ?? line;
          seen.set(line.id, effect(at, qty) === 'split' ? { ...at, qty: round(at.qty - qty) } : { ...at, status: 'bought' });
        }
        swap(partsBox, ...boxes.map((b) => b.el));
        partsBox.hidden = !boxes.length;

        const open = !boxes.length || (split && left !== null && left > 0), used = new Set(boxes.map((b) => b.line)), all = m.suggestions.filter((s) => !used.has(s.line.id));
        const text = boxes.length ? leftText(left) : m.taken ? `${rowName(m.taken)} takes the line that fits. Is it another one?` : all.length ? (all.length === 1 ? 'Is it this line?' : 'Which line is it?') : 'No line on your list fits.';
        if (ask.textContent !== text) ask.textContent = text;
        ask.hidden = !text;
        // While searching, the same lines stand in the search.
        drawOptions(open && !finding ? all.slice(0, SOME).map((s) => ({ line: s.line, s })) : []);
        options.hidden = !options.childElementCount;
        finder.hidden = !finding;
        find.setAttribute('aria-expanded', String(finding));
        drawFound();
        const others = m.filled && !chosen ? all.length : 0;
        const says = [note, together && 'Counted after the ticked rows above.', !note && others && `${others} other ${others === 1 ? 'line' : 'lines'} may fit too.`].filter(Boolean).join(' ');
        if (said.textContent !== says) said.textContent = says;
        said.classList.toggle('new', !!note);
        tick.checked = !!ticked;
        tick.disabled = !ready;
        // This text holds only together with the rows above, so the button for all of them does it.
        go.disabled = !ready || together;
        go.setAttribute('aria-describedby', boxes.map((b) => b.el.querySelector('.outcome')!.id).join(' '));
        hint(go, 'confirm');
        find.textContent = split ? 'Add another line' : boxes.length ? 'Choose another line' : 'Choose a line';
        hint(find, split ? 'add-line' : boxes.length ? 'choose-another' : 'choose');
        apart.textContent = split ? 'Add a separate purchase' : 'Separate purchase';
        hint(apart, split ? 'add-separate' : 'separate');
        apart.disabled = !split && boxes[0]?.line === null;
        cut.textContent = split ? 'Do not split' : 'Split';
        hint(cut, split ? 'do-not-split' : 'split');
        cut.hidden = !boxes.length || (!split && p.qty <= 1);
        el.classList.toggle('sel', !!ticked);
      },
    };
    return row;
  }
  type Row = ReturnType<typeof makeRow>;
  const rowName = (id: string) => { const at = waiting.findIndex((p) => p.id === id), mine = waiting[at]; return mine ? `The row above, order ${mine.orderId},` : 'A row above'; };

  // ---- What the buttons do

  /** One at a time. An error is said, and nothing was written then. */
  async function doing(what: string, fn: () => Promise<void>) {
    if (busy) return;
    busy = true;
    try { await fn(); } catch (e) { o.tell(`Could not ${what}: ${(e as Error).message ?? e}`); } finally { busy = false; }
  }
  const sync = (ids: string[]) => { send({ type: 'sync', list: o.list, ids }).catch(() => {}); };
  /** Read again. When the row with the focus is gone, the focus goes to the row that took its place, not to its button.
   *  The button for all ticked ones hides itself: then it goes to the page. */
  async function again() {
    const at = shown().findIndex((r) => r.el.contains(document.activeElement)), focused = document.activeElement;
    await o.reload();
    if (!focused?.isConnected || !(focused as HTMLElement).checkVisibility()) (shown()[Math.min(at, waiting.length - 1)]?.el ?? el).focus({ preventScroll: true });
  }
  const confirm = (which: Row[]) => doing('confirm', async () => {
    const parts = new Map(which.map((r) => [r.p.id, r.parts()]));
    const r = await confirmPurchases(o.list, which.map((x) => ({ id: x.p.id, parts: parts.get(x.p.id)! })));
    sync(r.ids);
    for (const id of r.changed) rows.get(id)?.say('Your list changed meanwhile, so nothing was done. This is how it is now.');
    await again();
    if (r.done.length) o.tell(`Sorted ${r.done.length}.${r.changed.length ? ` ${r.changed.length} not: the list changed. Look at the row.` : ''}`, () => undo([...r.done].reverse()));
    else o.tell('Nothing was done: the list changed. Look at the row again.');
  });
  /** The last one first, so each finds the list as it left it. */
  const undo = (ids: string[]) => doing('undo', async () => {
    let n = 0, says = '', held = 0;
    const away = new Set<string>();
    for (const id of ids) {
      const r = await undoPurchase(o.list, id);
      sync(r?.ids ?? []);
      if (r?.moved) { held++; r.moved.forEach((l) => away.add(l)); }
      if (!r || r.moved) continue;
      n++;
      says = undoneText(r);
      if (says) notes.set(id, says);
    }
    const not = held && awayText(held, (await getLists()).filter((l) => away.has(l.id)).map((l) => l.name));
    await again();
    o.tell([n ? `Undone. ${n === 1 ? 'It is' : `${n} are`} to sort again.` : held ? 'Nothing was changed.' : 'It was undone already.', n && held ? `${held} not.` : '', not].filter(Boolean).join(' '));
    if (n) focusRow(ids.at(-1)!);
  });
  const without = (row: Row, fn: typeof ignorePurchase, text: string, undo?: () => void) => doing('do that', async () => {
    const ok = await fn(o.list, row.p.id);
    await again();
    o.tell(ok ? text : 'It was sorted or removed in another window already.', ok ? undo : undefined);
  });
  const back = (id: string) => doing('put it back', async () => {
    const ok = await putBackPurchase(o.list, id);
    await again();
    o.tell(ok ? 'It is to sort again.' : 'It was put back already.');
    if (ok) focusRow(id);
  });
  /** For rows that are drawn only after the next reading. */
  const notes = new Map<string, string>();
  function focusRow(id: string) {
    const row = rows.get(id);
    row?.el.focus({ preventScroll: true });
    row?.el.scrollIntoView({ block: 'center' });
    return !!row;
  }

  // ---- Sorted and ignored

  function past(state: 'sorted' | 'ignored', title: string) {
    const count = h('span', {}), box = h('div', { class: 'past' }), made = new Map<string, HTMLElement>();
    const details = h('details', { class: 'done', 'data-testid': state, ontoggle: () => draw() }, h('summary', {}, icon('chevron'), count), box);
    const line = (p: Purchase) => h('div', { class: 'was', role: 'group', tabindex: -1, 'aria-label': nameOf(p), 'data-testid': state + '-row', 'data-id': p.id }, pictureOf(p),
      h('div', { class: 'about' }, h('div', { class: 'title' }, nameOf(p)), h('div', { class: 'help' }, [variantText(p.variants), aboutText(p), 'Order ' + p.orderId].filter(Boolean).join(' · '))),
      h('span', { class: 'num' }, '×' + p.qty), h('div', { class: 'told' }, state === 'sorted' ? doneText(p.done) : 'Nothing on your list changed', h('div', { class: 'help' }, day(p.decidedAt!))),
      hint(h('button', { type: 'button', class: 'btn secondary', 'data-testid': 'undo-' + state, 'aria-label': 'Undo ' + nameOf(p), onclick: () => (state === 'sorted' ? undo([p.id]) : back(p.id)) }, 'Undo'), `undo-${state}`));
    function draw() {
      const all = purchases.filter((p) => p.state === state).sort((a, b) => b.decidedAt!.localeCompare(a.decidedAt!) || inOrder(a, b));
      count.textContent = `${title}: ${all.length}`;
      details.hidden = !all.length;
      const now = details.open ? all : [], keys = now.map((p) => p.id + p.decidedAt);
      for (const k of made.keys()) if (!keys.includes(k)) made.delete(k);
      swap(box, ...now.map((p, i) => { const at = made.get(keys[i]!) ?? line(p); made.set(keys[i]!, at); return at; }));
    }
    /** Unfold it and go to this one. */
    function go(id: string) {
      if (!purchases.some((p) => p.id === id && p.state === state)) return false;
      details.open = true;
      draw();
      const at = [...box.children].find((x): x is HTMLElement => (x as HTMLElement).dataset.id === id);
      at?.focus({ preventScroll: true });
      at?.scrollIntoView({ block: 'center' });
      return true;
    }
    return { el: details, draw, go };
  }
  const sorted = past('sorted', 'Sorted'), ignored = past('ignored', 'Ignored');

  // ---- The page

  const head = h('b', { 'data-testid': 'sort-count' }), list = h('div', { class: 'buys' });
  const strip = h('div', { class: 'strip' }, head, h('div', { class: 'yours' }, h('b', {}, 'What it does to your list'), ' ', h('span', {}, 'Nothing changes before you click Confirm.')));
  const none = h('div', { class: 'empty', 'data-testid': 'sort-empty' }, h('div', { class: 'blank' }), h('h2', {}, 'Nothing to sort'),
    h('p', {}, 'Purchases come here from a shop. Open the page of your orders at Shopee, click the OpenCart button next to Chrome\'s address bar, and record what you bought.'));
  const all = h('button', { type: 'button', class: 'btn primary', 'data-testid': 'confirm-ticked', onclick: (e: MouseEvent) => { if (e.detail < 2) confirm(shown().filter((r) => r.ticked)); } });
  const ticks = h('span', {}), together = h('div', { class: 'together', role: 'group', 'aria-label': 'Ticked purchases' }, ticks, all);
  const el = h('section', { class: 'to-sort', tabindex: -1, 'aria-label': 'To sort', 'data-testid': 'to-sort' }, strip, none, list, together, sorted.el, ignored.el);

  function draw() {
    waiting = purchases.filter((p) => p.state === 'to-sort').sort(inOrder);
    for (const id of rows.keys()) if (!waiting.some((p) => p.id === id)) rows.delete(id);
    for (const p of waiting) if (!rows.has(p.id)) rows.set(p.id, makeRow(p));
    for (const [id, text] of notes) if (rows.has(id)) { rows.get(id)!.say(text); notes.delete(id); }
    const mine = shown(), chosen: Record<string, Part[]> = {};
    for (const r of mine) { const c = r.chosen(); if (c) chosen[r.p.id] = c; }
    const inside = mine.find((r) => r.el.contains(document.activeElement)), seen = new Map<string, Item>();
    matchPurchases(items, waiting, chosen).forEach((m, i) => mine[i]!.draw(m, seen));
    swap(list, ...mine.map((r) => r.el));
    // What had the focus is no longer there: stay in the row.
    if (inside?.el.isConnected && !(document.activeElement as HTMLElement).checkVisibility?.()) inside.el.focus({ preventScroll: true });
    else if (inside?.el.isConnected && document.activeElement === document.body) inside.el.focus({ preventScroll: true });
    head.textContent = `${mine.length} to sort`;
    strip.hidden = !mine.length;
    none.hidden = !!mine.length;
    const n = mine.filter((r) => r.ticked).length;
    together.hidden = !n;
    ticks.textContent = `${n} ticked`;
    all.textContent = `Confirm ${n}`;
    sorted.draw();
    ignored.draw();
  }
  return {
    el,
    draw(now: Item[], bought: Purchase[]) { items = now; purchases = bought; draw(); },
    /** Go to a purchase: where it waits, or below under Sorted or Ignored. */
    go: (id: string) => focusRow(id) || sorted.go(id) || ignored.go(id),
    /** Names of the purchases with something chosen and not confirmed. */
    open: () => shown().filter((r) => r.touched).map((r) => nameOf(r.p)),
  };
}
