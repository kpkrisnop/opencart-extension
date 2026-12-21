// Frozen copy of the V1 code (git e52a819) for the migration tests. Do not update it.
import { hash } from '../../../src/lib/extract';
import type { Item, Status } from './schema';

export interface Extracted {
  name: string | null; price: number | null; currency: string | null; originalPrice: number | null; image: string | null; images: string[];
  variant: string | null; sku: string | null; qty: number | null; seller: string | null; url: string | null; productId: string | null; description: string | null;
}
export const emptyExtracted = (): Extracted => ({ name: null, price: null, currency: null, originalPrice: null, image: null, images: [], variant: null, sku: null, qty: null, seller: null, url: null, productId: null, description: null });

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

export function itemId(site: string, productId: string, variant: string | null | undefined): string {
  const vk = variantKey(variant);
  return `${site}:${productId}${vk ? ':' + hash(vk) : ''}`;
}

export interface SaveMeta {
  site: string;
  capturedFrom: Item['capturedFrom'];
  adapterVersion: string | null;
  tags?: string[];
  project?: string | null;
  status?: Status;
  notes?: string;
  now?: string;
}

/** Page data is untrusted: only http(s) links are stored (no javascript: or data:). */
const web = (u: string | null) => (u && /^https?:\/\//i.test(u) ? u : null);

export function toItem(e: Extracted, m: SaveMeta): Item {
  const now = m.now ?? new Date().toISOString();
  const productId = e.productId ?? 'unknown';
  return {
    id: itemId(m.site, productId, e.variant),
    site: m.site,
    productId,
    url: web(e.url) ?? '',
    name: e.name ?? '(no name)',
    images: (e.images.length ? e.images : [e.image]).filter((u): u is string => !!web(u)),
    price: e.price,
    currency: e.currency,
    originalPrice: e.originalPrice,
    variant: { label: e.variant, sku: e.sku },
    qty: e.qty ?? 1,
    seller: e.seller,
    description: e.description,
    specs: {},
    capturedFrom: m.capturedFrom,
    capturedAt: now,
    createdAt: now,
    updatedAt: now,
    priceHistory: e.price !== null ? [{ price: e.price, currency: e.currency, at: now }] : [],
    tags: [...new Set(m.tags ?? [])],
    project: m.project ?? null,
    status: m.status ?? (m.capturedFrom === 'cart' ? 'in-cart' : 'want'),
    notes: m.notes ?? '',
    adapterVersion: m.adapterVersion,
  };
}

const PRICE_POINT_MIN_GAP_MS = 60 * 60 * 1000;

/** Merge a fresh capture into the stored record: fresh extraction wins, user data (tags, project, status, notes) is kept or extended. */
export function mergeItem(old: Item, fresh: Item): Item {
  const pick = <T>(a: T, b: T) => (b === null || b === undefined || b === '' || (Array.isArray(b) && !b.length) ? a : b);
  const history = [...old.priceHistory];
  const last = history[history.length - 1];
  if (fresh.price !== null) {
    const p = { price: fresh.price, currency: fresh.currency, at: fresh.capturedAt };
    // ponytail: one point per price change, or per hour when unchanged; enough for a sparkline.
    if (!last || last.price !== p.price || Date.parse(p.at) - Date.parse(last.at) >= PRICE_POINT_MIN_GAP_MS) history.push(p);
  }
  const newPrice = fresh.price !== null && fresh.price !== old.price;
  return {
    ...old,
    url: pick(old.url, fresh.url),
    name: fresh.name !== '(no name)' ? fresh.name : old.name,
    images: pick(old.images, fresh.images),
    price: pick(old.price, fresh.price),
    currency: pick(old.currency, fresh.currency),
    // The strike-through price belongs to the price it was captured with.
    originalPrice: newPrice ? fresh.originalPrice : pick(old.originalPrice, fresh.originalPrice),
    variant: { label: pick(old.variant.label, fresh.variant.label), sku: pick(old.variant.sku, fresh.variant.sku) },
    // Cart rows carry the real quantity. An item page's 1 is only the default, so it never replaces a stored quantity.
    qty: fresh.capturedFrom === 'cart' || fresh.qty > 1 ? fresh.qty : old.qty,
    seller: pick(old.seller, fresh.seller),
    description: pick(old.description, fresh.description),
    capturedFrom: fresh.capturedFrom,
    capturedAt: fresh.capturedAt,
    updatedAt: fresh.capturedAt,
    priceHistory: history,
    tags: [...new Set([...old.tags, ...fresh.tags])],
    project: fresh.project ?? old.project,
    status: old.status === 'bought' || old.status === 'dropped' ? old.status : fresh.capturedFrom === 'cart' ? 'in-cart' : old.status,
    notes: old.notes || fresh.notes,
    adapterVersion: fresh.adapterVersion,
  };
}