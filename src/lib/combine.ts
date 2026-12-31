import { choiceKey } from './choices';
import { hasOwnId, joinTags, variantKey } from './merge';
import type { Item, PricePoint, Status } from './schema';
import { variantText } from './variants';

// Equal lines made into one, by hand only. What the result looks like and how it is taken apart again; no database here. The step itself is in move.ts.

const lower = (s: string | null) => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
/** The same for lines of the same choice of the same product. Without the shop's own id different products can share a key, so the words must be the same too. */
const product = (it: Item) => it.productKey + (hasOwnId(it.productId) ? '' : '\n' + [lower(it.name), variantKey(variantText(it.variants)), lower(it.seller)].join('\n'));
/** Whether these can be meant as one: two or more, all of the same product and choice. Then the button shows, also when whyNot() has something to say. */
export const equalLines = (items: Item[]) => items.length > 1 && new Set(items.map(product)).size === 1;

const STATUS: Record<Status, string> = { want: 'Want', 'in-cart': 'In cart', bought: 'Bought', dropped: 'Dropped' };
const and = (words: string[]) => (words.length < 2 ? words.join('') : words.slice(0, -1).join(', ') + ' and ' + words.at(-1));
/** The different ones, in the spelling that comes first. */
const kinds = (names: string[]) => names.filter((n, i) => names.findIndex((x) => choiceKey(x) === choiceKey(n)) === i);

/** Why these are not combined and what to do first, for a person. undefined: they can be. A status or project is never picked for anyone. */
export function whyNot(items: Item[]): string | undefined {
  if (!equalLines(items)) return 'Only items of the same product and the same choice can be combined.';
  const status = kinds(items.map((it) => STATUS[it.status])), project = kinds(items.flatMap((it) => it.project || [])), currency = kinds(items.flatMap((it) => (it.price === null ? [] : it.currency || 'no currency')));
  return [
    ...(status.length > 1 ? [`The status differs: ${and(status)}. Give them the same status first.`] : []),
    ...(project.length > 1 ? [`The project differs: ${and(project)}. Give them the same project first.`] : []),
    ...(currency.length > 1 ? [`The currency of the price differs: ${and(currency)}. Such prices cannot be compared, so these stay separate.`] : []),
    // A line from Notion can have no quantity. It shows as 0, and in a sum nobody would see that it is missing.
    ...(items.some((it) => !(it.qty > 0)) ? ['A quantity is missing. Fill it in first.'] : []),
  ].join(' ') || undefined;
}

/** 0.1 + 0.2 is 0.3. */
const round = (n: number) => Number(n.toFixed(6));
const pointKey = (p: PricePoint, currency: string | null) => JSON.stringify([p.price, p.currency ?? currency, p.at, p.by ?? null]);
/** When the price of a line was last seen: captured, or typed in Notion after that. */
const seen = (it: Item) => { const last = it.priceHistory.at(-1); return last?.price === it.price && last.at > it.capturedAt ? last.at : it.capturedAt; };

/** The oldest first. The same on every computer, also for lines that were saved in one step. */
export const byAge = (items: Item[]) => [...items].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || (a.id < b.id ? -1 : 1));

/** The one line that is left: the oldest, with what the others add to it. Ask whyNot() first. */
export function combineLines(items: Item[], now: string): Item {
  const all = byAge(items), oldest = all[0]!, priced = all.filter((it) => it.price !== null);
  // Of two seen at the same moment the later line, whose point then also stands last in the history.
  const last = priced.reduce<Item | undefined>((a, b) => (a && seen(a) > seen(b) ? a : b), undefined);
  const first = <T>(of: (it: Item) => T, there: (v: T) => boolean = (v) => !!v): T => { const v = all.map(of); return v.find(there) ?? v[0]!; };
  const currency = last ? last.currency : first((it) => it.currency), points = new Map<string, PricePoint>();
  for (const it of all) {
    const own: PricePoint[] = it.priceHistory.length || it.price === null ? it.priceHistory : [{ price: it.price, currency: it.currency, at: it.capturedAt, ...(it.priceBy && { by: it.priceBy }) }];
    // A point without a currency has that of its line, which can be another one now.
    for (const p of own) { const k = pointKey(p, it.currency); if (!points.has(k)) points.set(k, p.currency == null && it.currency !== currency ? { ...p, currency: it.currency } : p); }
  }
  const orders = new Map<string, number>();
  for (const o of all.flatMap((it) => it.orders ?? [])) orders.set(o.id, round((orders.get(o.id) ?? 0) + o.qty));
  const { priceBy: _, orders: __, ...rest } = oldest, by = last ? last.priceBy : oldest.priceBy;
  return {
    ...rest,
    qty: round(all.reduce((n, it) => n + it.qty, 0)),
    price: last ? last.price : null, currency, originalPrice: last ? last.originalPrice : first((it) => it.originalPrice, (v) => v !== null), capturedAt: (last ?? oldest).capturedAt, ...(by && { priceBy: by }),
    priceHistory: [...points.values()].sort((a, b) => a.at.localeCompare(b.at)),
    tags: joinTags(...all.flatMap((it) => it.tags)),
    project: first((it) => it.project),
    notes: all.map((it) => it.notes).filter((n, i, notes) => n.trim() && notes.findIndex((x) => x.trim() === n.trim()) === i).join('\n'),
    ...(orders.size && { orders: [...orders].map(([id, qty]) => ({ id, qty })) }),
    specs: first((it) => it.specs, (v) => Object.keys(v).length > 0), description: first((it) => it.description), sku: first((it) => it.sku), seller: first((it) => it.seller),
    url: first((it) => it.url), images: first((it) => it.images, (v) => v.length > 0),
    updatedAt: now,
  };
}

/** These say something only together: a price that someone changed must not get the currency from before. */
const PRICE = ['price', 'currency', 'originalPrice', 'priceBy', 'capturedAt'] as const;
/** What a person calls the fields. The others are not mentioned. */
const WORDS: Partial<Record<keyof Item, string>> = { name: 'name', status: 'status', qty: 'quantity', price: 'price', project: 'project', tags: 'tags', notes: 'notes', seller: 'store', url: 'link', images: 'picture', variants: 'choice', sku: 'SKU', specs: 'specs', description: 'description' };

/** The line that was left as it was before, field by field. What someone changed since stays as it is now, and is named in "stayed"; of a changed
 *  quantity only what was added goes, unless it is the one from before again (another computer has undone the same), and of a changed history only the points that were added: they are on their own line again. */
export function splitLine(now: Item, was: Item, after: Item): { item: Item; stayed: string[] } {
  const same = (f: keyof Item) => JSON.stringify(now[f]) === JSON.stringify(after[f]);
  const changed = new Set((Object.keys({ ...was, ...after, ...now }) as (keyof Item)[]).filter((f) => !same(f)));
  if (PRICE.some((f) => changed.has(f))) PRICE.forEach((f) => changed.add(f));
  const item: Item = { ...was, ...Object.fromEntries([...changed].map((f) => [f, now[f]])), id: now.id, updatedAt: now.updatedAt };
  if (changed.has('qty') && now.qty !== was.qty) item.qty = Math.max(1, round(now.qty - (after.qty - was.qty)));
  if (changed.has('priceHistory')) {
    const own = new Set(was.priceHistory.map((p) => pointKey(p, was.currency))), added = new Set(after.priceHistory.map((p) => pointKey(p, after.currency)).filter((k) => !own.has(k)));
    item.priceHistory = now.priceHistory.filter((p) => !added.has(pointKey(p, now.currency)));
  }
  return { item, stayed: Object.entries(WORDS).filter(([f]) => changed.has(f as keyof Item) && JSON.stringify(item[f as keyof Item]) !== JSON.stringify(was[f as keyof Item])).map(([, word]) => word) };
}
/** After Undo. what: the fields of the line that was left which stayed as someone changed them. status: the one that someone gave it meanwhile. All lines that came back have it now, so it is not in "what". */
export interface Stayed { name: string; what: string[]; status?: Status }
/** For a person. */
export const stayedText = ({ name, what, status }: Stayed) => [
  ...(status ? [`"${name}" was marked as ${STATUS[status]} meanwhile, so every item that came back is ${STATUS[status]} now.`] : []),
  ...(what.length ? [`"${name}" was changed meanwhile, and that stays. Not as before: ${and(what)}.`] : []),
].join(' ');
