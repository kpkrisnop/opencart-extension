import { choiceKey } from '../lib/choices';
import type { Item, PricePoint, Status } from '../lib/schema';
import { variantText } from '../lib/variants';

export type StatusFilter = Status | 'all';
export interface Filters { q: string; status: StatusFilter; tag: string; project: string; site: string }
export const emptyFilters = (): Filters => ({ q: '', status: 'all', tag: '', project: '', site: '' });

const hay = (it: Item) => [it.name, variantText(it.variants), it.notes, it.url, it.seller, it.project, ...it.tags, ...it.aliases].filter(Boolean).join(' ').toLowerCase();

/** Everything except the status filter (the count cards show counts under the other filters). */
export function filterExceptStatus(items: Item[], f: Filters): Item[] {
  const words = f.q.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((it) => {
    if (f.tag && !it.tags.some((t) => choiceKey(t) === choiceKey(f.tag))) return false;
    if (f.project && choiceKey(it.project ?? '') !== choiceKey(f.project)) return false;
    if (f.site && it.site !== f.site) return false;
    if (words.length) { const h = hay(it); if (!words.every((w) => h.includes(w))) return false; }
    return true;
  });
}

export function filterItems(items: Item[], f: Filters): Item[] {
  return filterExceptStatus(items, f)
    .filter((it) => f.status === 'all' || it.status === f.status)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function counts(items: Item[]): Record<StatusFilter, number> {
  const c: Record<StatusFilter, number> = { all: items.length, want: 0, 'in-cart': 0, bought: 0, dropped: 0 };
  for (const it of items) c[it.status]++;
  return c;
}

export function facets(items: Item[]) {
  const uniq = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b));
  /** "Desk" and "desk" are one choice. The spelling used most often is shown, the first one on a tie. Items are never rewritten. */
  const names = (xs: (string | null)[]) => {
    const by = new Map<string, Map<string, number>>();
    for (const x of xs) if (x && choiceKey(x)) { const m = by.get(choiceKey(x)) ?? new Map<string, number>(); m.set(x, (m.get(x) ?? 0) + 1); by.set(choiceKey(x), m); }
    return [...by.values()].map((m) => [...m].reduce((a, b) => (b[1] > a[1] ? b : a))[0]).sort((a, b) => a.localeCompare(b));
  };
  return { tags: names(items.flatMap((i) => i.tags)), projects: names(items.map((i) => i.project)), sites: uniq(items.map((i) => i.site)) };
}

/** Saved prices in the item's current currency. Points in another currency cannot be compared. */
export const pricePoints = (it: Item) => it.priceHistory.filter((p) => (p.currency ?? it.currency) === it.currency).map((p) => p.price);

/** Every saved price, newest first. The lowest is marked when there is something to compare it with, in the item's current currency. */
export function historyPoints(it: Item): { price: number; currency: string | null; at: string; by?: string; lowest: boolean }[] {
  // A line without points can still have a price: that is one point.
  const all: PricePoint[] = it.priceHistory.length || it.price === null ? it.priceHistory : [{ price: it.price, currency: it.currency, at: it.capturedAt, by: it.priceBy }];
  const prices = pricePoints(it), low = Math.min(...prices), differ = prices.some((p) => p !== low);
  return all.map((p) => ({ ...p, currency: p.currency ?? it.currency }))
    .map((p) => ({ ...p, lowest: differ && p.currency === it.currency && p.price === low }))
    .reverse().sort((a, b) => b.at.localeCompare(a.at));
}

/** Change from the first saved price to the current one. null with fewer than two points or no change. */
export function priceChange(it: Item): { from: number; to: number; diff: number } | null {
  const h = pricePoints(it);
  if (h.length < 2) return null;
  const from = h[0]!, to = h[h.length - 1]!;
  return from === to ? null : { from, to, diff: Math.round((to - from) * 100) / 100 };
}

export function withTag(it: Item, tag: string, add: boolean): Item {
  const same = (t: string) => choiceKey(t) === choiceKey(tag);
  const tags = add ? (it.tags.some(same) ? it.tags : [...it.tags, tag]) : it.tags.filter((t) => !same(t));
  return { ...it, tags };
}

/** Sum of price x qty per currency, from the rows. */
export function totals(items: Item[]): Record<string, number> {
  const t: Record<string, number> = {};
  for (const it of items) if (it.price !== null) {
    const c = it.currency ?? '';
    t[c] = Math.round(((t[c] ?? 0) + it.price * it.qty) * 100) / 100;
  }
  return t;
}

export function money(v: number | null, currency: string | null): string {
  if (v === null) return '–';
  try { if (currency) return new Intl.NumberFormat('th-TH', { style: 'currency', currency, maximumFractionDigits: 2 }).format(v); } catch { /* unknown code */ }
  return new Intl.NumberFormat('th-TH', { maximumFractionDigits: 2 }).format(v) + (currency ? ' ' + currency : '');
}

/** SVG polyline points for a price history in a w x h box (flat line in the middle when all prices are equal). */
export function sparkPoints(prices: number[], w: number, h: number, pad = 2): string {
  if (!prices.length) return '';
  const min = Math.min(...prices), max = Math.max(...prices);
  const n = prices.length;
  return prices.map((p, i) => {
    const x = n === 1 ? w / 2 : pad + (i * (w - 2 * pad)) / (n - 1);
    const y = max === min ? h / 2 : pad + ((max - p) * (h - 2 * pad)) / (max - min);
    return `${+x.toFixed(1)},${+y.toFixed(1)}`;
  }).join(' ');
}

export const STATUS_LABEL: Record<StatusFilter, string> = { all: 'All', want: 'Want', 'in-cart': 'In cart', bought: 'Bought', dropped: 'Dropped' };
