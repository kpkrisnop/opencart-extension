import type { Item } from '../lib/schema';
import { variantText } from '../lib/variants';
import type { CardFont } from './card-font';
import { fitOf, labelOf, pieces, type Piece } from './label';

/** What the card on a shop's page says. The price is written here, so that the injected part needs nothing from outside. */
export interface CardData {
  name: string;
  variant: string | null;
  /** null: not known (stored as 0). Chrome drops a null on its way into the page, so there it is undefined. */
  qty: number | null;
  /** Empty: no price. */
  price: Piece[];
  fit: number;
  note: string | null;
  tone: 'low' | 'up' | null;
}
export function cardData(it: Item): CardData {
  const price = it.price === null ? [] : pieces(it.price, it.currency);
  return { name: it.name, variant: variantText(it.variants) || null, qty: it.qty > 0 ? it.qty : null, price, fit: fitOf(price, 7), ...(labelOf(it) ?? { note: null, tone: null }) };
}

/** Injected into the shop's page, so it is self-contained: no imports, nothing from outside the function.
 *  Its CSS is a copy of colours in base.css (tests/shop-card.test.ts compares them). The shop's CSS cannot reach into the shadow root, and a
 *  style sheet object, unlike a style element or a picture, is not subject to the shop's content rules. Neither is a font made from bytes. It
 *  gets a new name for each card, and besides it only generic names stand here: a shop can give any name it knows to a font of its own. */
export function showCard(d: CardData, font: CardFont = []) {
  document.getElementById('opencart-overlay')?.remove();
  const family = 'c' + crypto.getRandomValues(new Uint32Array(2)).join('');
  const css = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    .card {
      --row: #eef0f2; --label: #ffffff; --steel: #c8cfd5; --line: #b4bcc3; --edge: #6c767f; --ink: #101214; --mute: #4a535b;
      --bar: #101214; --on-bar: #ffffff; --low: #ffd80a; --on-low: #101214; --red: #a5160e;
      display: flex; flex-direction: column; width: min(236px, calc(100vw - 24px)); max-height: 60vh; border: 1px solid var(--edge);
      background: var(--row); color: var(--ink); font: 400 13px/1.4 ${family}, system-ui, sans-serif; font-variant-numeric: tabular-nums; text-align: left; overflow-wrap: anywhere;
    }
    :host::before, :host::after { content: none !important; display: none !important; }
    .bar { flex: none; display: flex; align-items: center; gap: 8px; height: 32px; padding-left: 10px; background: var(--bar); color: var(--on-bar); font-size: 14px; font-weight: 800; }
    .bar svg { flex: none; width: 16px; height: 16px; }
    .close { all: unset; display: grid; place-items: center; width: 44px; height: 32px; margin-left: auto; cursor: pointer; }
    .close:hover { background: #ffffff24; }
    .close:focus-visible { outline: 3px solid #8db8ff; outline-offset: -3px; }
    .about { display: grid; grid-auto-rows: max-content; gap: 2px; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 6px 10px 7px; }
    .name { display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden; max-height: calc(1.5em - 1px); line-height: 1.5; }
    small { display: block; color: var(--mute); font-size: 12px; font-weight: 600; line-height: 1.4; }
    .variant { font-size: 16px; font-weight: 700; line-height: 1.35; }
    .ledge { flex: none; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 12px; padding: 4px 10px 7px; border-top: 1px solid var(--edge); background: var(--steel); }
    .qty b { display: block; font-size: calc(40px * var(--fit, 1)); font-weight: 800; line-height: 1.1; white-space: nowrap; }
    .qty b.none { font-size: 16px; line-height: 1.5; }
    .cost { min-width: 0; }
    .label { min-width: 104px; padding: 4px 6px 2px; border: 1px solid var(--line); background: var(--label); }
    .label.low { border-color: var(--low); background: var(--low); color: var(--on-low); }
    .label.low small { color: var(--on-low); }
    .label.up small { color: var(--red); }
    .p { display: flex; align-items: flex-start; font-size: calc(21px * var(--fit, 1)); font-weight: 800; line-height: 1; white-space: nowrap; }
    .p.none { font-size: 16px; color: var(--mute); line-height: 1.5; }
    .cur, sup { font-size: .5em; font-weight: 700; line-height: 1.25; vertical-align: baseline; }
    .cur { margin-right: .14em; }
    .cur.after { margin: 0 0 0 .2em; }
    sup { margin-left: .1em; }
    .vh { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
    @media (prefers-color-scheme: dark) {
      .card { --row: #1c2023; --label: #2b3034; --steel: #33393e; --line: #4a5258; --edge: #7f8a93; --ink: #f3f5f6; --mute: #b4bdc4; --bar: #07090a; --on-bar: #f3f5f6; --red: #ff8074; }
    }`;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, ...kids: (Node | string)[]) => {
    const e = document.createElement(tag);
    e.className = cls;
    e.append(...kids); // a string becomes text, never HTML
    return e;
  };
  const drawing = (box: string, ...paths: [d: string, look: Record<string, string>][]) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', box);
    svg.setAttribute('aria-hidden', 'true');
    for (const [d, look] of paths) {
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      for (const [k, v] of Object.entries({ d, ...look })) p.setAttribute(k, v);
      svg.append(p);
    }
    return svg;
  };

  const host = document.createElement('div');
  host.id = 'opencart-overlay';
  // Important, on the element itself: no rule of the shop is stronger.
  host.style.cssText = ['all: initial', 'display: block', 'position: fixed', 'inset: 12px 12px auto auto', 'z-index: 2147483647', 'direction: ltr', 'color-scheme: light dark'].map((r) => r + ' !important').join(';');
  const root = host.attachShadow({ mode: 'closed' }); // the shop cannot read what is in it
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  root.adoptedStyleSheets = [sheet];

  const close = el('button', 'close', drawing('0 0 20 20', ['M5 5l10 10M15 5L5 15', { fill: 'none', stroke: 'currentColor', 'stroke-width': '2' }]));
  close.type = 'button';
  close.setAttribute('aria-label', 'Close');
  const faces = font.map(({ data, range }) => new FontFace(family, Uint8Array.from(atob(data), (c) => c.charCodeAt(0)), { weight: '100 900', unicodeRange: range }));
  const leave = () => { host.remove(); faces.forEach((f) => document.fonts.delete(f)); };
  close.onclick = leave;
  const name = el('p', 'name', d.name);
  name.title = d.name;
  const qty = el('b', d.qty ? '' : 'none', d.qty ? String(d.qty) : 'Not known');
  if (d.qty) qty.style.setProperty('--fit', String(Math.min(1, 3 / String(d.qty).length)));
  const price = el('span', d.price.length ? 'p' : 'p none', ...(d.price.length ? d.price.map((x) => (x.as ? el(x.as === 'sup' ? 'sup' : 'span', x.as, x.text) : x.text)) : ['No price']));
  price.style.setProperty('--fit', String(d.fit));

  const card = el('section', 'card',
    el('div', 'bar', drawing('0 0 128 128', ['M64 0h40v48H64z', { fill: '#fff' }], ['M24 16h56v32H24z', { fill: '#8b95a1' }], ['M0 48h128v24h-8l-12 56H20L8 72H0z', { fill: '#ffd80a' }], ['M32 80h16v32H32zM56 80h16v32H56zM80 80h16v32H80z', { fill: '#101214' }]), 'OpenCart', close),
    // Only this part scrolls: the quantity is always in sight.
    el('div', 'about', name, el('p', 'variant', d.variant ? el('span', 'vh', 'Variant ') : '', d.variant || 'No variant saved')),
    el('div', 'ledge',
      el('div', 'qty', el('small', '', 'Quantity'), qty),
      el('div', 'cost', el('small', '', 'Saved price'), el('div', 'label' + (d.tone ? ' ' + d.tone : ''), price, ...(d.note ? [el('small', '', d.note)] : [])))));
  card.setAttribute('aria-label', 'Saved in OpenCart');
  card.setAttribute('role', 'status'); // read out without taking the focus
  // Only while the focus is in the card: elsewhere the key belongs to the shop.
  card.onkeydown = (e) => { if (e.key === 'Escape') { e.stopPropagation(); leave(); } };
  root.append(card);
  for (const f of faces) { document.fonts.add(f); f.loaded.catch(() => {}); } // not readable: the system font
  document.body.append(host); // the focus stays where it is
}
