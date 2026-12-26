import type { Item } from '../lib/schema';
import { day, historyPoints, knownCurrency, money, moneyParts, priceChange, priceMoves, pricePoints, priceSince, toBuy } from './logic';

/** A part of a written price. as: how it differs from the plain digits. The class names are those of base.css. */
export interface Piece { text: string; as?: 'cur' | 'cur after' | 'vh' | 'sup' }

const span = (cls: string, text = '') => { const e = document.createElement('span'); e.className = cls; e.textContent = text; return e; };

/** How far a price has to shrink to fit. room: how many digits fit at full size. */
export function fit(text: string, room: number): number {
  const wide = [...text].reduce((n, c) => n + (/[.,\s]/.test(c) ? 0.5 : 1), 0);
  return Math.max(0.4, Math.min(1, room / wide));
}

/** A price as on a shop's label: the currency small and high, and the cents too. Cents are two digits of a known currency: anything else keeps its point, or 12.5 would look like 12 to the power of 5. Its text is that of money(). */
export function pieces(v: number, currency: string | null): Piece[] {
  const parts = moneyParts(v, currency);
  const cents = knownCurrency(currency) && parts.find((p) => p.type === 'fraction')?.value.length === 2;
  return parts.map(({ type, value }, i) => ({ text: value,
    ...(type === 'currency' ? { as: i ? 'cur after' : 'cur' } : cents && type === 'decimal' ? { as: 'vh' } : cents && type === 'fraction' ? { as: 'sup' } : {}) }));
}
/** The small pieces take half the room. */
export const fitOf = (all: Piece[], room: number) => fit(all.map((p) => (!p.as ? p.text : p.as === 'vh' ? '' : 'x'.repeat(Math.ceil(p.text.length / 2)))).join(''), room);

/** Currencies come from shop pages, so all of it is set as text. */
export function price(v: number | null, currency: string | null, room: number): HTMLElement {
  if (v === null) return span('p none', 'No price');
  const el = span('p'), all = pieces(v, currency);
  for (const { text, as } of all) {
    if (as === 'sup') { const s = document.createElement('sup'); s.textContent = text; el.append(s); } else el.append(as ? span(as, text) : text);
  }
  el.style.setProperty('--fit', fitOf(all, room).toFixed(3));
  return el;
}

/** The line under the price, and its tone: yellow ("low") only for a lower price on something that is still to buy. null: never had a price. */
export function labelOf(it: Item): { note: string; tone: 'low' | 'up' | null } | null {
  if (!historyPoints(it).length) return null;
  const change = priceChange(it), prices = pricePoints(it);
  const note = it.price === null ? (prices.length ? `last ${money(prices.at(-1)!, it.currency)}` : 'not known') : change ? `${money(Math.abs(change.diff), it.currency)} ${change.diff < 0 ? 'less' : 'more'}` : 'since ' + day(priceSince(it));
  return { note, tone: change && toBuy(it) ? (change.diff < 0 ? 'low' : 'up') : null };
}

/** The price label of a line or card: the price, how it moved, and an edge for each older price. It is the button that shows the history,
 *  or without bind only a label. Yellow: labelOf. */
export function priceLabel(it: Item, bind?: (button: HTMLElement) => void): HTMLElement {
  const stack = span('stack'), points = historyPoints(it), says = labelOf(it);
  if (!says) {
    const none = span('label');
    none.append(price(null, null, 10));
    stack.append(none);
    return stack;
  }
  const change = priceChange(it), prices = pricePoints(it), moved = says.note;
  const note = span('since' + (says.tone === 'up' ? ' up' : ''), moved);
  const label = bind ? document.createElement('button') : span('');
  label.className = 'label' + (bind ? ' hist' : '') + (says.tone === 'low' ? ' low' : '');
  label.append(price(it.price, it.currency, 10), note);
  for (let i = Math.min(2, priceMoves(it)); i > 0; i--) stack.append(span('old o' + i));
  stack.append(label);
  if (!bind) return stack;
  label.setAttribute('type', 'button');
  label.dataset.testid = 'history';
  const range = prices.length > 1 ? `, low ${money(Math.min(...prices), it.currency)}, high ${money(Math.max(...prices), it.currency)}` : '';
  label.setAttribute('aria-label', `${it.price === null ? 'No price' : money(it.price, it.currency)}, ${change ? moved + ' than when saved' : moved}. Price history of ${it.name}: ${points.length} point${points.length === 1 ? '' : 's'}${range}`);
  bind(label);
  return stack;
}
