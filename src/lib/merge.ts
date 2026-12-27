import { idPerVariantSites } from './adapters';
import { choiceKey } from './choices';
import type { Extracted } from './extracted';
import { hash } from './extract';
import type { Item, Status, Variant } from './schema';
import { variantText } from './variants';

/** A "Label:" prefix. Without a space after the colon it must have no digits, or "Ratio 1:10" and "Ratio 2:10" would both become "10". */
const LABEL = /^(?:[^:：]{1,40}[:：]\s+|[^:：\d]{1,40}[:：])/;

/** "Color: Atom Voice" and "Atom Voice" give the same key, on an item page and in a cart. */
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
const web = (u: string | null) => (u && /^https?:\/\//i.test(u) ? u : null);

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
    ...(e.orderId && { orders: [{ id: e.orderId, qty: e.qty }] }),
  };
}
