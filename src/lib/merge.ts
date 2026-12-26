import { idPerVariantSites } from './adapters';
import { choiceKey } from './choices';
import type { Extracted } from './extracted';
import { hash } from './extract';
import { nameFits } from './page-data';
import type { Item, Status, Variant } from './schema';
import { variantText } from './variants';

/** A "Label:" prefix. Without a space after the colon it must have no digits, or "Ratio 1:10" and "Ratio 2:10" would both become "10". */
const LABEL = /^(?:[^:：]{1,40}[:：]\s+|[^:：\d]{1,40}[:：])/;

/** "Color: Atom Voice" and "Atom Voice" give the same key, so item-page and cart-row saves merge. */
export function variantKey(label: string | null | undefined): string {
  if (!label) return '';
  return label
    .split(/\s*[,;|]\s*|\s+\/\s+/)
    .map((seg) => seg.replace(LABEL, '').toLowerCase().replace(/\s+/g, ''))
    .filter(Boolean)
    .join('|');
}

/** Not the shop's own id: missing, or made by extract.ts from the address (u...) or the name (n...), which two sizes can share. */
const MADE_UP = /^(?:unknown|[un][0-9a-z]{1,7})?$/;

/** An id from the shop itself, which says for certain which product it is. */
export const hasOwnId = (productId: string) => !MADE_UP.test(productId);

/** The product id alone says which product and choice it is. */
export const idIsKey = (site: string, productId: string) => idPerVariantSites.has(site) && hasOwnId(productId);

/** The same choice gives the same key as V1's item id, so new captures match migrated items. */
export function productKey(site: string, productId: string, variants: Variant[]): string {
  if (idIsKey(site, productId)) return `${site}:${productId}`;
  const vk = variantKey(variantText(variants));
  return `${site}:${productId}${vk ? ':' + hash(vk) : ''}`;
}

/** The key a stored line should have by the adapters in use. It differs from the stored key only after a shop got or lost "idPerVariant";
 *  every other key stays as it is, because lines from V1 and from Notion can have a key of their own. */
export function currentKey(it: Item): string {
  const productId = String(it.productId ?? ''), bare = `${it.site}:${productId}`;
  if (idIsKey(it.site, productId)) return bare;
  if (it.productKey !== bare || !hasOwnId(productId)) return it.productKey;
  // The key names no choice: there is none, or it was made while the shop had the option. A V1 line gets its id back.
  return it.id === bare || it.id.startsWith(bare + ':') ? it.id : productKey(it.site, productId, it.variants);
}

const lower = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
interface Words { name: string | null; variants: Variant[]; seller: string | null }
/** Without the shop's id only the words are left. Never certain. */
export const looksLike = (a: Words, b: Words) =>
  !!a.name && !!b.name && nameFits(lower(a.name), lower(b.name)) && variantKey(variantText(a.variants)) === variantKey(variantText(b.variants))
  && (!a.seller || !b.seller || lower(a.seller) === lower(b.seller));

/** "Desk" and "desk" are one tag, as in Notion. The first spelling stays, so put the tags already on the line first. */
export const joinTags = (...tags: string[]) => tags.filter((t, i) => tags.findIndex((x) => choiceKey(x) === choiceKey(t)) === i);

export interface SaveMeta {
  site: string;
  capturedFrom: Item['capturedFrom'];
  adapterVersion: string | null;
  tags?: string[];
  project?: string | null;
  status?: Status;
  notes?: string;
  addedBy?: string;
  now?: string;
}

/** Page data is untrusted: only http(s) links are stored (no javascript: or data:). */
export const web = (u: string | null) => (u && /^https?:\/\//i.test(u) ? u : null);

/** A new line. Throws when the quantity is missing: a wrong quantity is worse than asking. */
export function toItem(e: Extracted, m: SaveMeta): Item {
  if (e.qty === null || !(e.qty > 0 && e.qty < Infinity)) throw new Error(`Fill in the quantity of "${e.name ?? 'this item'}"`);
  const now = m.now ?? new Date().toISOString();
  const productId = e.productId ?? 'unknown', by = m.addedBy && { by: m.addedBy };
  return {
    id: crypto.randomUUID(),
    productKey: productKey(m.site, productId, e.variants),
    site: m.site,
    productId,
    url: web(e.url) ?? '',
    name: e.name ?? '(no name)',
    images: (e.images.length ? e.images : [e.image]).filter((u): u is string => !!web(u)),
    price: e.price,
    currency: e.currency,
    originalPrice: e.originalPrice,
    variants: e.variants,
    sku: e.sku,
    qty: e.qty,
    seller: e.seller,
    description: e.description,
    specs: e.specs,
    capturedFrom: m.capturedFrom,
    capturedAt: now,
    createdAt: now,
    updatedAt: now,
    priceHistory: e.price !== null ? [{ price: e.price, currency: e.currency, at: now, ...by }] : [],
    tags: joinTags(...(m.tags ?? [])),
    project: m.project ?? null,
    status: m.status ?? (m.capturedFrom === 'cart' ? 'in-cart' : 'want'),
    notes: m.notes ?? '',
    aliases: [],
    adapterVersion: m.adapterVersion,
    ...(m.addedBy && { addedBy: m.addedBy }),
    ...(m.addedBy && e.price !== null && { priceBy: m.addedBy }),
  };
}

/** Still to buy. */
export const isOpen = (it: Item) => it.status === 'want' || it.status === 'in-cart';

const PRICE_POINT_MIN_GAP_MS = 60 * 60 * 1000;

const pick = <T>(a: T, b: T) => (b === null || b === undefined || b === '' || (Array.isArray(b) && !b.length) ? a : b);

/** What a fresh price changes on the stored line. */
export function priceSeen(old: Item, fresh: Item): Pick<Item, 'price' | 'priceBy' | 'currency' | 'originalPrice' | 'priceHistory'> {
  const history = [...old.priceHistory];
  const last = history[history.length - 1];
  if (fresh.price !== null) {
    const p = { price: fresh.price, currency: fresh.currency, at: fresh.capturedAt, ...(fresh.priceBy && { by: fresh.priceBy }) };
    // ponytail: one point per price change, or per hour when unchanged; enough for a sparkline. Another person seeing the same price counts too.
    if (!last || last.price !== p.price || (p.by && p.by !== last.by) || Date.parse(p.at) - Date.parse(last.at) >= PRICE_POINT_MIN_GAP_MS) history.push(p);
  }
  const newPrice = fresh.price !== null && fresh.price !== old.price;
  return {
    price: pick(old.price, fresh.price),
    // Who saw this price. Without a name it is unknown; the old name belongs to the old price.
    priceBy: fresh.price !== null ? fresh.priceBy : old.priceBy,
    currency: pick(old.currency, fresh.currency),
    // The strike-through price belongs to the price it was captured with.
    originalPrice: newPrice ? fresh.originalPrice : pick(old.originalPrice, fresh.originalPrice),
    priceHistory: history,
  };
}

/** Added once. Whole lines count: "shelf 1" is not in "shelf 12". */
export const joinNotes = (old: string, more: string) => (`\n${old}\n`.includes(`\n${more}\n`) ? old : [old, more].filter(Boolean).join('\n'));

/** Merge a fresh capture into the stored line: fresh extraction wins, user data (tags, project, status, notes) is kept or extended.
 *  add: the quantities are summed; replace: the fresh quantity. */
export function mergeItem(old: Item, fresh: Item, qty: 'add' | 'replace'): Item {
  return {
    ...old,
    url: pick(old.url, fresh.url),
    name: fresh.name !== '(no name)' ? fresh.name : old.name,
    images: pick(old.images, fresh.images),
    ...priceSeen(old, fresh),
    // A cart shows one combined text; it does not replace the named groups an item page gave for the same choice.
    variants: old.variants.some((v) => v.name) && !fresh.variants.some((v) => v.name) ? old.variants : pick(old.variants, fresh.variants),
    sku: pick(old.sku, fresh.sku),
    qty: qty === 'add' ? +(old.qty + fresh.qty).toFixed(3) : fresh.qty,
    seller: pick(old.seller, fresh.seller),
    description: pick(old.description, fresh.description),
    specs: Object.keys(fresh.specs).length ? fresh.specs : old.specs,
    capturedFrom: fresh.capturedFrom,
    capturedAt: fresh.capturedAt,
    updatedAt: fresh.capturedAt,
    tags: joinTags(...old.tags, ...fresh.tags),
    project: fresh.project ?? old.project,
    status: old.status === 'bought' || old.status === 'dropped' ? old.status : fresh.capturedFrom === 'cart' ? 'in-cart' : old.status,
    notes: joinNotes(old.notes, fresh.notes), // typed for this save: added to what is there
    adapterVersion: fresh.adapterVersion,
  };
}

/** Whether two lines say the same, so that they can be one. KP's choice: everything a person sets or sees on a line, and the orders it was bought with. Not who
 *  added it, dates, price history, picture, description and ids, which differ on almost every line, and not the link: one product has several. */
export function sameInfo(a: Item, b: Item): boolean {
  const set = (xs: string[]) => [...new Set(xs)].sort().join('\n');
  const about = (it: Item) => JSON.stringify([it.productKey, set(it.variants.map((v) => JSON.stringify([v.name, v.value]))), it.price, choiceKey(it.currency ?? ''),
    it.status, choiceKey(it.project ?? ''), set(it.tags.map(choiceKey)), it.originalPrice,
    (it.orders ?? []).map((o) => JSON.stringify([o.id, o.qty])).sort(), ...[it.notes, it.name, it.seller, it.sku].map((s) => (s ?? '').trim())]);
  return a.productId !== 'unknown' && about(a) === about(b); // without its id it can be any product of the shop
}

/** The orders of two copies of a line, as something to spread. Each one is there once, or, when the quantities are added, as often as on both. */
export function joinOrders(a: Item['orders'] = [], b: Item['orders'] = [], add = false): Pick<Item, 'orders'> {
  const left = [...a];
  const more = b.filter((o) => {
    const at = add ? -1 : left.findIndex((x) => x.id === o.id && x.qty === o.qty);
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
  return a.length + more.length ? { orders: [...a, ...more] } : {};
}

/** Put an equal line into this one. add: its quantity too; a copy adds none, or copying twice would double it. The earlier line says when it was first saved, and by whom. */
export function combine(line: Item, other: Item, add: boolean, now: string): Item {
  const seen = new Set<string>(), first = other.createdAt < line.createdAt ? other : line;
  const points = [line, other].flatMap((it) => it.priceHistory.map((p) => ({ p, key: JSON.stringify([p.price, p.currency ?? it.currency, p.at, p.by]) })))
    .filter(({ key }) => !seen.has(key) && seen.add(key)).map(({ p }) => p).sort((a, b) => a.at.localeCompare(b.at));
  const next = { ...line, qty: add ? +(line.qty + other.qty).toFixed(3) : line.qty, priceHistory: points, createdAt: first.createdAt, addedBy: first.addedBy, ...joinOrders(line.orders, other.orders, add) };
  return JSON.stringify(next) === JSON.stringify(line) ? line : { ...next, updatedAt: now };
}
