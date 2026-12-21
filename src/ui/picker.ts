import './picker.css';
import { choiceKey, choiceName, type ChoiceKind } from '../lib/choices';
import { chip } from './chips';

export interface PickerOpts {
  kind: ChoiceKind;
  /** Tags: many. Project and filters: one. */
  multi: boolean;
  /** Offer "Create ...". Filters choose among existing names only. */
  create: boolean;
  /** Accessible name of the field. */
  label: string;
  /** Visible caption above the box (not a <label>: a click on a label would reach the first chip's button). */
  caption?: string;
  testid: string;
  placeholder?: string;
  /** The names in use now. Called each time the menu opens or changes. */
  options: () => string[];
  value?: string[];
  /** The chosen names changed (not text still being typed). */
  onChange?: (v: string[]) => void;
  /** The menu is about to open: a place to refresh what options() reads. */
  onOpen?: () => void;
}
export interface Picker {
  el: HTMLElement;
  input: HTMLInputElement;
  /** Chosen names, then text typed but not confirmed (it counts as picked). Spelling follows what is already in use. */
  get(): string[];
  /** Show these as chosen. Does nothing to the DOM when they already are. */
  set(v: string[]): void;
  /** Chosen names and typed text gone. */
  clear(): void;
  /** The names in use changed: redraw an open menu. */
  refresh(): void;
}
interface Row { name: string; create: boolean }

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: (Node | string)[]) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids);
  return e;
};
/** One name per choiceKey, the first spelling wins. */
const unique = (names: string[]) => {
  const seen = new Set<string>();
  return names.filter((n) => { const k = choiceKey(n); if (!k || seen.has(k)) return false; seen.add(k); return true; });
};
let uid = 0;

export function picker(o: PickerOpts): Picker {
  const id = 'pk' + ++uid;
  let value = unique(o.value ?? []);
  let open = false, active = -1, composing = false;
  let rows: Row[] = [];

  const input = el('input', { type: 'text', class: 'pk-input', role: 'combobox', 'aria-autocomplete': 'list', 'aria-haspopup': 'listbox', 'aria-expanded': 'false', 'aria-controls': id + '-list',
    autocomplete: 'off', spellcheck: 'false', 'aria-label': o.label, 'data-testid': o.testid });
  const box = el('div', { class: 'pk-box' }, input);
  const menu = el('ul', { class: 'pk-menu', id: id + '-list', role: 'listbox', 'aria-label': o.label, hidden: '' });
  if (o.multi) menu.setAttribute('aria-multiselectable', 'true');
  const root = el('div', { class: 'pk' }, o.caption ? el('label', { class: 'pk-cap', for: id }, o.caption) : '', box, menu);
  input.id = id;

  /** The spelling already in use wins: "desk" becomes "Desk" when "Desk" is on the list. */
  const canon = (s: string) => {
    const n = choiceName(s);
    return o.options().concat(value).find((x) => choiceKey(x) === choiceKey(n)) ?? n;
  };
  const known = (n: string) => o.options().concat(value).some((x) => choiceKey(x) === choiceKey(n));
  const typed = () => (o.multi ? input.value.split(',') : [input.value]).map(canon).filter(Boolean).filter((n) => o.create || known(n));
  const get = () => (o.multi ? unique([...value, ...typed()]) : typed().length ? [typed()[0]!] : value.slice(0, 1));

  function drawChips() {
    for (const c of box.querySelectorAll('.pk-chip')) c.remove();
    for (const [i, n] of value.entries()) {
      const wrap = el('span', { class: 'pk-chip' }, chip(o.kind, n, () => { value.splice(i, 1); changed(); input.focus(); }));
      box.insertBefore(wrap, input);
    }
    input.placeholder = value.length ? '' : (o.placeholder ?? '');
  }
  function changed() {
    drawChips();
    if (open) draw(false);
    o.onChange?.([...value]);
    root.dispatchEvent(new Event('input', { bubbles: true })); // forms that watch their fields notice a pick
  }
  /** Choose a name. False when it was not accepted (not on the list, for a filter). */
  function pick(name: string) {
    const n = canon(name);
    if (!n || (!o.create && !known(n))) return false;
    if (o.multi) { if (!value.some((x) => choiceKey(x) === choiceKey(n))) value.push(n); } else value = [n];
    input.value = '';
    if (!o.multi) close();
    changed();
    return true;
  }

  function place() {
    const r = box.getBoundingClientRect();
    const reserve = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--pk-bottom')) || 0;
    const below = innerHeight - reserve - r.bottom - 8, above = r.top - 8;
    const flip = below < 150 && above > below;
    menu.style.left = r.left + 'px';
    menu.style.width = r.width + 'px';
    menu.style.maxHeight = Math.max(80, Math.min(260, flip ? above : below)) + 'px';
    menu.style.top = flip ? 'auto' : r.bottom + 4 + 'px';
    menu.style.bottom = flip ? innerHeight - r.top + 4 + 'px' : 'auto';
  }

  function build(): Row[] {
    const q = choiceKey(input.value);
    const taken = new Set(o.multi ? value.map(choiceKey) : []);
    const list = unique(o.options()).filter((n) => !taken.has(choiceKey(n)) && choiceKey(n).includes(q))
      .sort((a, b) => Number(choiceKey(b).startsWith(q)) - Number(choiceKey(a).startsWith(q))); // "t": tools before gift
    const out: Row[] = list.map((name) => ({ name, create: false }));
    if (o.create && q && !known(q)) out.push({ name: choiceName(input.value), create: true });
    return out;
  }
  /** Redraw the menu. On typing the highlight goes to the exact match, else the first match, else "Create", as in Notion. */
  function draw(reset: boolean) {
    const was = rows[active]?.name;
    rows = build();
    const q = choiceKey(input.value);
    const same = was === undefined ? -1 : rows.findIndex((r) => r.name === was);
    if (reset || same < 0) {
      // Nothing is highlighted before the user types or presses an arrow, so Enter never picks a choice by surprise.
      const exact = q ? rows.findIndex((r) => !r.create && choiceKey(r.name) === q) : -1;
      active = exact >= 0 ? exact : q && rows.length ? 0 : -1;
    } else active = same;
    menu.replaceChildren(...(rows.length ? rows.map((r, i) => {
      const li = el('li', { class: 'pk-opt', id: id + '-o' + i, role: 'option', 'aria-selected': String(i === active) });
      if (r.create) li.append(el('span', { class: 'pk-new' }, 'Create'), chip(o.kind, r.name));
      else li.append(chip(o.kind, r.name));
      li.onmousedown = (e) => e.preventDefault(); // focus stays in the field
      li.onclick = () => { pick(r.name); input.focus(); };
      return li;
    }) : [el('li', { class: 'pk-opt', role: 'option', 'aria-disabled': 'true' }, o.create ? 'Type a name' : 'No match')]));
    if (active >= 0) input.setAttribute('aria-activedescendant', id + '-o' + active); else input.removeAttribute('aria-activedescendant');
    menu.children[active]?.scrollIntoView?.({ block: 'nearest' });
    place();
  }
  const move = (dir: 1 | -1) => {
    if (!rows.length) return;
    active = active < 0 ? (dir > 0 ? 0 : rows.length - 1) : (active + dir + rows.length) % rows.length;
    draw(false);
  };
  function show() {
    if (open) return;
    o.onOpen?.();
    open = true;
    menu.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    draw(true);
    addEventListener('resize', place);
    addEventListener('scroll', place, true);
  }
  function close() {
    if (!open) return;
    open = false;
    menu.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    removeEventListener('resize', place);
    removeEventListener('scroll', place, true);
  }

  /** A comma, typed or pasted, ends a name, as Notion allows no commas in names. */
  function onText() {
    if (o.multi && !composing && input.value.includes(',')) {
      const parts = input.value.split(',');
      const rest = parts.pop()!.trimStart();
      for (const p of parts) pick(p);
      input.value = rest; // pick() clears the box
      if (open) draw(true);
    }
    if (!open) show(); else draw(true);
  }

  input.addEventListener('input', onText);
  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', () => { composing = false; onText(); });
  input.addEventListener('focus', show);
  input.addEventListener('blur', close);
  input.addEventListener('keydown', (e) => {
    // The Enter (or comma) that ends an IME composition is not a pick.
    if (e.isComposing || composing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) show(); else move(e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Enter' || e.key === ',') {
      if (e.key === ',' || open || input.value.trim()) e.preventDefault();
      // A comma ends the name as typed; Enter takes the highlighted one.
      if (e.key === 'Enter' && open && rows[active]) pick(rows[active]!.name);
      else if (input.value.trim()) pick(input.value);
    } else if (e.key === 'Backspace' && !input.value && value.length) {
      e.preventDefault();
      value.pop();
      changed();
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation(); // closing the menu is the whole job of this key press
      close();
    }
  });
  // A click anywhere in the box goes to the field; the box itself is not focusable.
  box.addEventListener('mousedown', (e) => { if (e.target !== input && !(e.target as HTMLElement).closest('.chip-x')) { e.preventDefault(); input.focus(); show(); } });
  box.addEventListener('click', (e) => { if (e.target === input) show(); });

  drawChips();
  return {
    el: root, input, get,
    set(v) {
      const next = unique(v);
      if (next.join('\n') === value.join('\n')) return;
      value = next;
      drawChips();
    },
    clear() {
      if (!value.length && !input.value) return;
      value = [];
      input.value = '';
      drawChips();
      if (open) draw(true);
    },
    refresh() { if (open) draw(false); },
  };
}
