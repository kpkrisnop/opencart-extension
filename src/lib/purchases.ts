import { emptyExtracted } from './extracted';
import { toItem } from './merge';
import type { Item, Variant } from './schema';

/** One product row of one order, as 1.9.0 recorded it until a person had sorted it. The table stays as it was, and is only read: it knows orders that
 *  no line names. */
export interface Purchase {
  id: string;
  site: string;
  orderId: string;
  /** null when the page gave no certain id. */
  productId: string | null;
  /** '' when the page gave none, as is the link. */
  name: string;
  variants: Variant[];
  url: string;
  image: string | null;
  seller: string | null;
  qty: number;
  price: number | null;
  currency: string | null;
  recordedAt: string;
  recordedBy: string;
  adapterVersion: string;
  state: 'to-sort' | 'sorted' | 'ignored';
  /** Sorted: the lines that it was put on. */
  done?: { line: string }[];
}

/** The Bought line for a purchase that nobody had sorted. It has the id of the purchase and the time at which that was recorded. */
export const boughtLine = (p: Purchase): Item => ({ ...toItem({ ...emptyExtracted(), name: p.name || null, price: p.price, currency: p.currency, image: p.image, variants: p.variants,
  seller: p.seller, url: p.url, productId: p.productId, qty: p.qty || 1, orderId: p.orderId },
{ site: p.site, capturedFrom: 'listing', adapterVersion: p.adapterVersion, addedBy: p.recordedBy, status: 'bought', now: p.recordedAt }), id: p.id, qty: p.qty, orders: [{ id: p.orderId, qty: p.qty }] });
