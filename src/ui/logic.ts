import { choiceKey } from '../lib/choices';
import type { Item, PricePoint, Status } from '../lib/schema';
import { variantText } from '../lib/variants';

export type StatusFilter = Status | 'all';
export interface Filters { q: string; status: StatusFilter; tag: string; project: string; site: string; cheaper: boolean }
export const emptyFilters = (): Filters => ({ q: '', status: 'all', tag: '', project: '', site: '', cheaper: false });

const hay = (it: Item) => [it.name, variantText(it.variants), it.notes, it.url, it.seller, it.project, ...it.tags].filter(Boolean).join(' ').toLowerCase();

/** Everything except the status filter (the count cards show counts under the other filters). */
export function filterExceptStatus(items: Item[], f: Filters): Item[] {
  const words = f.q.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((it) => {
    if (f.tag && !it.tags.some((t) => choiceKey(t) === choiceKey(f.tag))) return false;
    if (f.project && choiceKey(it.project ?? '') !== choiceKey(f.project)) return false;
    if (f.site && it.site !== f.site) return false;
    if (f.cheaper && !isCheaper(it)) return false;
    if (words.length) { const h = hay(it); if (!words.every((w) => h.includes(w))) return false; }
    return true;
  });
}

export function filterItems(items: Item[], f: Filters, sort: Sort = NEWEST): Item[] {
  return sortItems(filterExceptStatus(items, f).filter((it) => f.status === 'all' || it.status === f.status), sort);
}

const DATES = ['Oldest first', 'Newest first'] as const, WORDS = ['A to Z', 'Z to A'] as const;
/** What the list can be sorted by. ways: the text for up and for down. down: starts with the largest. */
export const SORTS = {
  created: { label: 'Date saved', ways: DATES, down: true },
  updated: { label: 'Last changed', ways: DATES, down: true },
  price: { label: 'Price', ways: ['Lowest first', 'Highest first'], down: false },
  name: { label: 'Name', ways: WORDS, down: false },
  by: { label: 'Added by', ways: WORDS, down: false },
} as const;
export interface Sort { by: keyof typeof SORTS; down: boolean }
/** A logbook: what was saved last stands on top, also when an older line was changed since. */
export const NEWEST: Sort = { by: 'created', down: true };
/** As stored on this computer. Anything else gives the usual order. */
export function readSort(text: string | null): Sort {
  const [by, way] = (text ?? '').split(' ');
  return Object.hasOwn(SORTS, by!) && (way === 'up' || way === 'down') ? { by: by as Sort['by'], down: way === 'down' } : NEWEST;
}
export const writeSort = (s: Sort) => `${s.by} ${s.down ? 'down' : 'up'}`;

const words = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
/** Prices in different currencies cannot be compared: each currency is a group of its own, baht first. A price without a currency comes after them. */
const group = (it: Item) => { const c = it.currency?.toUpperCase(); return !c ? '2' : c === 'THB' ? '0' : '1' + c; };
const ORDER: Record<Sort['by'], (a: Item, b: Item) => number> = {
  updated: (a, b) => a.updatedAt.localeCompare(b.updatedAt),
  created: (a, b) => a.createdAt.localeCompare(b.createdAt),
  price: (a, b) => a.price! - b.price!,
  name: (a, b) => words.compare(a.name, b.name),
  by: (a, b) => words.compare(a.addedBy!, b.addedBy!),
};
/** A new array. Without a price or a name an item is last in both directions. Equal ones: last changed first. */
export function sortItems(items: Item[], { by, down }: Sort): Item[] {
  const none = (it: Item) => (by === 'price' && it.price === null) || (by === 'by' && !it.addedBy?.trim());
  return [...items].sort((a, b) =>
    Number(none(a)) - Number(none(b))
    || (by === 'price' && !none(a) && group(a).localeCompare(group(b)))
    || (!none(a) && ORDER[by](a, b) * (down ? -1 : 1))
    || b.updatedAt.localeCompare(a.updatedAt));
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

/** Change from the first saved price to the current one. null with fewer than two points, no change, or no price now (it can be emptied in Notion). */
export function priceChange(it: Item): { from: number; to: number; diff: number } | null {
  const h = pricePoints(it);
  if (it.price === null || h.length < 2) return null;
  const from = h[0]!, to = h[h.length - 1]!;
  return from === to ? null : { from, to, diff: Math.round((to - from) * 100) / 100 };
}

/** Still to buy. Only then does a lower or higher price matter. */
export const toBuy = (it: Item) => it.status === 'want' || it.status === 'in-cart';

/** What is yellow on the label: still to buy, and for less than when it was saved. */
export const isCheaper = (it: Item) => toBuy(it) && (priceChange(it)?.diff ?? 0) < 0;

/** How often the price changed, in the item's current currency. */
export const priceMoves = (it: Item) => pricePoints(it).filter((p, i, all) => i > 0 && p !== all[i - 1]).length;

/** Since when the current price holds. */
export function priceSince(it: Item): string {
  const same = it.priceHistory.filter((p) => (p.currency ?? it.currency) === it.currency), last = same.at(-1);
  if (!last) return it.capturedAt;
  let i = same.length - 1;
  while (i > 0 && same[i - 1]!.price === last.price) i--;
  return same[i]!.at;
}

export function withTag(it: Item, tag: string, add: boolean): Item {
  const same = (t: string) => choiceKey(t) === choiceKey(tag);
  const tags = add ? (it.tags.some(same) ? it.tags : [...it.tags, tag]) : it.tags.filter((t) => !same(t));
  return { ...it, tags };
}

/** The tags that taking these off removed come back, spelled as before and behind the tag they stood behind. Everything else is as it is now: a tag added since stays, one taken off since stays away. */
export function tagsBack(now: string[], before: string[], removed: string[]): string[] {
  const keys = new Set(removed.map(choiceKey)), have = new Set(now.map(choiceKey)), tags = [...now];
  before.forEach((t, i) => {
    if (!keys.has(choiceKey(t)) || have.has(choiceKey(t))) return; // the second: someone put it back since
    let at = 0;
    for (let k = i - 1; k >= 0 && !at; k--) at = tags.findIndex((x) => choiceKey(x) === choiceKey(before[k]!)) + 1;
    tags.splice(at, 0, t);
  });
  return tags;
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

/** What these cost together: "฿5,318 + US$9", and "1 without a price". Baht first, so the order does not depend on that of the rows. Either can be empty. */
export function sumParts(items: Item[]): [sum: string, none: string] {
  const rank = (c: string) => (!c ? '2' : c.toUpperCase() === 'THB' ? '0' : '1' + c);
  const sum = Object.entries(totals(items)).sort(([a], [b]) => rank(a).localeCompare(rank(b))).map(([c, v]) => money(v, c || null)).join(' + ');
  const none = items.filter((i) => i.price === null).length;
  return [sum, none ? `${none} without a price` : ''];
}
export const sumText = (items: Item[]) => sumParts(items).filter(Boolean).join(', ');

const CURRENCIES = new Set((Intl as unknown as { supportedValuesOf(key: 'currency'): string[] }).supportedValuesOf('currency'));
/** A currency code the browser knows. Pages also give words such as "บาท". */
export const knownCurrency = (c: string | null) => CURRENCIES.has((c ?? '').toUpperCase());

/** A price in pieces, for the label. An unknown currency goes behind the number. */
export function moneyParts(v: number, currency: string | null): { type: string; value: string }[] {
  const o: Intl.NumberFormatOptions & { trailingZeroDisplay: 'stripIfInteger' } = { maximumFractionDigits: 2, trailingZeroDisplay: 'stripIfInteger' };
  try { if (currency) return new Intl.NumberFormat('th-TH', { style: 'currency', currency, ...o }).formatToParts(v); } catch { /* unknown code */ }
  const parts: { type: string; value: string }[] = new Intl.NumberFormat('th-TH', o).formatToParts(v);
  return currency ? [...parts, { type: 'literal', value: ' ' }, { type: 'currency', value: currency }] : parts;
}

/** "฿350" and "฿88.50": no cents where there are none, as on a label. */
export const money = (v: number | null, currency: string | null): string => (v === null ? '–' : moneyParts(v, currency).map((p) => p.value).join(''));

/** "3 Dec", with the year when it is not this one. */
export const day = (iso: string) => {
  const d = new Date(iso);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) });
};
/** "3 Dec, 14:05": the time of a save. */
export const when = (iso: string) => `${day(iso)}, ${new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;

export const STATUS_LABEL: Record<StatusFilter, string> = { all: 'All', want: 'Want', 'in-cart': 'In cart', bought: 'Bought', dropped: 'Dropped' };

const SITE_LABEL: Record<string, string> = { 'shopee.co.th': 'Shopee', 'aliexpress.com': 'AliExpress', 'homepro.co.th': 'HomePro', 'thaiwatsadu.com': 'Thaiwatsadu' };
export const siteName = (site: string) => SITE_LABEL[site] ?? site;

/** The rows under their shops, shops by name. Inside a shop the order of the rows stays. */
export function bySite(rows: Item[]): { site: string; items: Item[] }[] {
  const sites = new Map<string, Item[]>();
  for (const it of rows) { const all = sites.get(it.site); if (all) all.push(it); else sites.set(it.site, [it]); }
  return [...sites].map(([site, items]) => ({ site, items })).sort((a, b) => words.compare(siteName(a.site), siteName(b.site)) || a.site.localeCompare(b.site));
}
