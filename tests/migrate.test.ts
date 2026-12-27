import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { describe, expect, it } from 'vitest';
import { emptyExtracted } from '../src/lib/extracted';
import { toItem } from '../src/lib/merge';
import type { Purchase } from '../src/lib/purchases';
import { ItemSchema, type Item } from '../src/lib/schema';
import { name, open, v1, v1Database } from './fixtures/v1/database';
import { OpenCartDB as V1DB } from './fixtures/v1/db';

describe('V1 database opened by V2', () => {
  it('keeps every row, field by field', async () => {
    const at = name();
    const before = await v1Database(at);
    expect(before).toHaveLength(11);
    const d = await open(at);
    const after = new Map((await d.items.toArray()).map((i) => [i.id, i]));
    expect(after.size).toBe(before.length);
    const label: Record<string, Item['variants']> = {
      named: [{ name: 'Color', value: 'Red' }, { name: 'Size', value: '42 EU' }],
      combined: [{ name: null, value: '0.6 mm,50 cm' }],
    };
    for (const { variant, ...same } of before) {
      const got = after.get(same.id)!;
      expect(got).toEqual({ ...same, productKey: same.id, variants: label[same.productId] ?? [], sku: variant.sku, aliases: [] });
      expect(ItemSchema.safeParse(got).error).toBeUndefined();
    }
    expect(after.get(before.find((b) => b.productId === 'named')!.id)!.priceHistory).toHaveLength(2);
    expect(await d.table('itemsV1').toArray()).toEqual(before); // the untouched copy
    expect(await d.items.where('tags').equals('ของขวัญ').count()).toBe(1);
    d.close();
    const again = await open(at); // the upgrade runs once
    expect(await again.items.toArray()).toEqual([...after.values()]);
  });
  it('odd rows cannot stop the upgrade', async () => {
    const at = name();
    const d1 = new V1DB(at);
    await d1.items.bulkPut([{ id: 'bare' } as any, { ...v1('x'), variant: null } as any, { ...v1('y'), variant: { label: 7 } } as any]);
    d1.close();
    const d = await open(at);
    expect(await d.items.count()).toBe(3);
    expect(await d.items.get('bare')).toMatchObject({ productKey: 'bare', variants: [], sku: null, aliases: [] });
    expect((await d.items.get(v1('y').id))!.variants).toEqual([{ name: null, value: '7' }]);
  });
  it('a V1 row written after the upgrade is converted at the next start', async () => {
    const at = name();
    await v1Database(at);
    const d = await open(at);
    await d.items.put(v1('late') as any);
    d.close();
    const again = await open(at);
    expect(await again.items.get(v1('late').id)).toMatchObject({ productKey: v1('late').id, aliases: [] });
    expect(await again.items.filter((r) => !r.variants).count()).toBe(0);
    expect(await again.itemsV1.get(v1('late').id)).toEqual(v1('late'));
  });
});

/** A database as an earlier version left it, with lines and, from 1.9.0, purchases. */
async function before(version: 3 | 4, items: object[], purchases: object[] = []) {
  const at = name(), d = new Dexie(at);
  d.version(1).stores({ items: 'id, site, project, status, *tags, updatedAt' });
  d.version(2).stores({ items: 'id, productKey, site, project, status, *tags, updatedAt', itemsV1: 'id' });
  d.version(3).stores({ rows: '[ds+id], ds', deleted: '[ds+id], ds' });
  if (version > 3) d.version(4).stores({ purchases: 'id, orderId, productKey, state' });
  await d.open();
  await d.table('items').bulkAdd(items);
  if (version > 3) await d.table('purchases').bulkAdd(purchases);
  d.close();
  return at;
}
const old = (id: string, o: Partial<Item> = {}): Item => ({ ...toItem({ ...emptyExtracted(), name: 'Item ' + id, productId: id, price: 100, currency: 'THB', qty: 2, url: 'https://s.test/' + id }, { site: 's.test', capturedFrom: 'cart', adapterVersion: '3', now: '2026-12-01T00:00:00.000Z', tags: ['desk'], addedBy: 'Som' }), id,
  priceHistory: [{ price: 90, currency: 'THB', at: '2026-11-01T00:00:00.000Z' }, { price: 100, currency: 'THB', at: '2026-12-01T00:00:00.000Z', by: 'Som' }], ...o });
const purchase = (id: string, o: Partial<Purchase> = {}) => ({ id, site: 's.test', orderId: 'A1', row: 0, productId: '7', productKey: 's.test:7', name: 'Pump ' + id, variants: [{ name: null, value: '12V' }], url: 'https://s.test/7', image: 'https://s.test/7.jpg', seller: 'Shop', qty: 3,
  price: 50, currency: 'THB', recordedAt: '2026-12-20T03:00:00.000Z', recordedBy: 'Nid', adapterVersion: '5', state: 'to-sort' as const, ...o });

describe('databases of 1.8.2 and 1.9.0', () => {
  const lines = [old('1'), old('1b', { productKey: old('1').productKey, status: 'bought' }), old('2', { orders: [{ id: 'A0', qty: 2 }], notes: 'mine' })];
  it.each([3, 4] as const)('version %i: every line stays as it is', async (version) => {
    const d = await open(await before(version, lines));
    expect(await d.items.orderBy('id').toArray()).toEqual(lines);
    expect(await d.purchases.count()).toBe(0);
  });
  it('a purchase that waited becomes a Bought line, once; a sorted and an ignored one do not', async () => {
    const at = await before(4, lines, [purchase('w1'), purchase('w2', { productId: null, url: '', name: '', price: null, currency: null, image: null, recordedBy: '' }), purchase('s', { state: 'sorted' }), purchase('i', { state: 'ignored' })]);
    let d = await open(at);
    const items = await d.items.orderBy('id').toArray();
    expect(items.slice(0, 3)).toEqual(lines);
    expect(items.slice(3).map((i) => i.id)).toEqual(['w1', 'w2']);
    expect(items[3]).toMatchObject({ status: 'bought', name: 'Pump w1', productId: '7', url: 'https://s.test/7', images: ['https://s.test/7.jpg'], seller: 'Shop', qty: 3, price: 50, currency: 'THB', variants: [{ name: null, value: '12V' }],
      orders: [{ id: 'A1', qty: 3 }], createdAt: '2026-12-20T03:00:00.000Z', updatedAt: '2026-12-20T03:00:00.000Z', addedBy: 'Nid', priceBy: 'Nid' });
    expect(items[4]).toMatchObject({ status: 'bought', name: '(no name)', productId: 'unknown', url: '', price: null, images: [] });
    for (const i of items) expect(ItemSchema.parse(i)).toEqual(i);
    expect((await d.purchases.orderBy('id').toArray()).map((p) => [p.id, p.state])).toEqual([['i', 'ignored'], ['s', 'sorted'], ['w1', 'sorted'], ['w2', 'sorted']]);
    await d.items.delete('w1');
    d.close();
    d = await open(at);
    expect((await d.items.toArray()).map((i) => i.id)).toEqual(['1', '1b', '2', 'w2']);
  });
});
