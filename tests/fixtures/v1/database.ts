import { OpenCartDB } from '../../../src/lib/db';
import { OpenCartDB as V1DB, saveItems as v1Save } from './db';
import { emptyExtracted as v1Empty, toItem as v1ToItem } from './merge';
import type { Item as V1Item } from './schema';

let n = 0;
export const name = () => `migrate-${process.pid}-${n++}`;
export const v1 = (productId: string, o: object = {}, meta: object = {}) =>
  v1ToItem({ ...v1Empty(), name: 'Item ' + productId, price: 100, currency: 'THB', url: 'https://s.test/' + productId, productId, image: 'https://s.test/i.jpg', ...o }, { site: 's.test', capturedFrom: 'item', adapterVersion: 's.test@1', now: '2026-12-01T00:00:00.000Z', ...meta });

/** A V1 database written by the V1 code, with every kind of row it could hold. */
export async function v1Database(at: string): Promise<V1Item[]> {
  const d = new V1DB(at);
  await v1Save([
    v1('plain', { variant: null }, { tags: ['desk', 'ของขวัญ'], project: 'Kitchen', notes: 'two\nlines' }),
    v1('named', { variant: 'Color: Red, Size: 42 EU', sku: 'SKU-9', qty: 3, originalPrice: 200, seller: 'Shop', description: 'long' }),
    v1('combined', { variant: '0.6 mm,50 cm' }, { capturedFrom: 'cart' }),
    v1('noprice', { price: null, currency: null }),
    v1('nourl', { url: 'javascript:alert(1)', image: null, name: null }),
    v1(null as any, { productId: null }),
    v1('empty', { variant: '' }),
  ], d);
  await v1Save([v1('named', { variant: 'Color: Red, Size: 42 EU', price: 80 }, { now: '2026-12-05T00:00:00.000Z', tags: ['later'] })], d); // price history
  for (const status of ['want', 'in-cart', 'bought', 'dropped'] as const) await d.items.put({ ...v1('st-' + status), status, qty: 1.5 });
  const rows = await d.items.toArray();
  d.close();
  return rows;
}
export const open = async (at: string) => { const d = new OpenCartDB(at); await d.open(); return d; };
