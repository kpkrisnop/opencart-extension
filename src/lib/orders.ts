import { dbOf } from './db';
import type { Extracted } from './extracted';
import type { ListId } from './lists';
import { hasOwnId, variantKey } from './merge';
import { nameFits } from './page-data';
import type { Item, Variant } from './schema';
import { variantText } from './variants';

// Which rows of a page of orders were saved before. The order number on a line tells it. This only marks a row: it never stops a save.

interface Product { site: string; productId: string | null; name: string | null; variants: Variant[]; seller: string | null }
export interface SavedOrder extends Product { list: ListId; orderId: string }

const lower = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
const own = (id: string | null) => (id && hasOwnId(id) ? id : null);
const choice = (p: Product) => variantKey(variantText(p.variants));
/** Without the shop's id only the words are left. */
const looksLike = (a: Product, b: Product) => !!a.name && !!b.name && nameFits(lower(a.name), lower(b.name)) && choice(a) === choice(b) && (!a.seller || !b.seller || lower(a.seller) === lower(b.seller));

/** Everything on these lists that has an order number. */
export async function savedOrders(lists: ListId[]): Promise<SavedOrder[]> {
  const all = await Promise.all(lists.map(async (list) => {
    const db = dbOf(list);
    return { list, items: await db.items.toArray(), sorted: await db.purchases.where('state').equals('sorted').toArray() };
  }));
  const there = new Set(all.flatMap(({ items }) => items.map((it) => it.id)));
  const of = (list: ListId, orderId: string, p: Product): SavedOrder => ({ list, orderId, site: p.site, productId: own(p.productId), name: p.name, variants: p.variants, seller: p.seller });
  return all.flatMap(({ list, items, sorted }) => [
    ...items.flatMap((it: Item) => (it.orders ?? []).map((o) => of(list, o.id, it))),
    // In 1.9.0 a person could put an order on a line of another choice. The purchase still says what the row was.
    ...sorted.filter((p) => p.done?.some((d) => there.has(d.line))).map((p) => of(list, p.orderId, p)),
  ]);
}

/** For each row the lists that have it with this order number. */
export function savedOn(rows: Extracted[], site: string, saved: SavedOrder[]): ListId[][] {
  const same = (a: Extracted, b: Extracted) => a.orderId === b.orderId && !!own(a.productId) && a.productId === b.productId;
  return rows.map((e) => {
    const row: Product = { ...e, site, productId: own(e.productId) };
    // The words of the choice can differ from those on the line, which matters only when the order has this product more than once.
    const only = rows.filter((o) => same(o, e)).length === 1;
    const found = saved.filter((s) => s.orderId === e.orderId && s.site === site && (row.productId && s.productId ? row.productId === s.productId && (only || choice(row) === choice(s)) : looksLike(row, s)));
    return [...new Set(found.map((s) => s.list))];
  });
}
