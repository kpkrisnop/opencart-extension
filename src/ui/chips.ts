import { choiceKey, COLORS, COLORS_KEY, getNotionColors, type ChoiceKind, type Color, type NotionColors } from '../lib/choices';

let notion: NotionColors | null = null;
let loaded = false;

/** Same name, same colour: Notion's colour for the option when connected, else one computed from the name. */
export function colorOf(kind: ChoiceKind, name: string): Color {
  const key = choiceKey(name);
  const n = notion?.[kind]?.[key];
  if (n && COLORS.includes(n)) return n;
  let x = 0;
  for (const c of key) x = (x * 31 + c.codePointAt(0)!) >>> 0;
  return COLORS[1 + (x % (COLORS.length - 1))]!; // never "default": that is Notion's grey for "no colour chosen"
}

/** Re-colours every chip on the page after the colours changed. Chips are only ever re-classed, never rebuilt, so focus stays. */
function recolor() {
  for (const el of document.querySelectorAll<HTMLElement>('[data-chip]')) el.className = chipClass(el.dataset.chip as ChoiceKind, el.dataset.name!);
}
const chipClass = (kind: ChoiceKind, name: string) => `chip c-${colorOf(kind, name)}${kind === 'projects' ? ' proj' : ''}`;

/** Reads the colours Notion gave the options, and follows changes. Safe to call often. */
const onChanged = (ch: Record<string, { newValue?: unknown }>, area: string) => {
  if (area === 'local' && ch[COLORS_KEY]) { notion = (ch[COLORS_KEY].newValue as NotionColors | undefined) ?? null; recolor(); }
};
function start() {
  try {
    if (!browser.storage.onChanged.hasListener(onChanged as never)) browser.storage.onChanged.addListener(onChanged as never);
    if (!loaded) { loaded = true; getNotionColors().then((c) => { notion = c; recolor(); }).catch(() => {}); }
  } catch { /* no extension storage: the computed colours stay */ }
}

/** A coloured chip. The name is only ever set as text, and is shortened on screen by CSS with the whole name in the title. */
export function chip(kind: ChoiceKind, name: string, onRemove?: () => void): HTMLElement {
  start();
  const el = document.createElement('span');
  el.className = chipClass(kind, name);
  el.dataset.chip = kind;
  el.dataset.name = name;
  el.title = name;
  const text = document.createElement('span');
  text.className = 'chip-name';
  text.textContent = name;
  el.append(text);
  if (onRemove) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip-x';
    b.tabIndex = -1;
    b.textContent = '×';
    b.setAttribute('aria-label', 'Remove ' + name);
    b.onmousedown = (e) => e.preventDefault(); // the field keeps focus
    b.onclick = onRemove;
    el.append(b);
  }
  return el;
}
