import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type { ListId } from '../src/lib/lists';
import { emptyExtracted, type Extracted } from '../src/lib/extracted';
import { savedOn, type SavedOrder } from '../src/lib/orders';
import { computer, line } from './sync-client';

// Which rows of a page of orders were saved before. Invented orders of an invented shop.
const L = 'one' as ListId;
const row = (o: Partial<Extracted> = {}): Extracted => ({ ...emptyExtracted(), orderId: 'A1', name: 'Water pump', productId: '7', variants: [{ name: null, value: '12V' }], seller: 'Shop', qty: 1, ...o });
const saved = (o: Partial<SavedOrder> = {}): SavedOrder => ({ list: L, site: 's.test', orderId: 'A1', name: 'Water pump', productId: '7', variants: [{ name: 'Voltage', value: '12V' }], seller: 'Shop', ...o });
const marks = (rows: Extracted[], ...before: SavedOrder[]) => savedOn(rows, 's.test', before).map((l) => l.length > 0);

describe('a row was saved before', () => {
  it('when a line has the order number and the product', () => {
    expect(marks([row(), row({ orderId: 'A2' }), row({ productId: '8' })], saved())).toEqual([true, false, false]);
    expect(marks([row()], saved({ site: 'other.test' }))).toEqual([false]);
    expect(marks([row()])).toEqual([false]);
  });
  it('the choice counts only when the order has the product more than once', () => {
    const other = { variants: [{ name: null, value: '24V' }] };
    expect(marks([row(other)], saved())).toEqual([true]);
    expect(marks([row(), row(other)], saved())).toEqual([true, false]);
    expect(marks([row(), row()], saved())).toEqual([true, true]);
  });
  it('without an id on one of the two: by name, choice and store', () => {
    expect(marks([row({ productId: null })], saved())).toEqual([true]);
    expect(marks([row()], saved({ productId: null }))).toEqual([true]);
    expect(marks([row({ productId: null, name: 'Air pump' }), row({ productId: null, variants: [] }), row({ productId: null, seller: 'Other' })], saved())).toEqual([false, false, false]);
  });
  it('says each list once', () => {
    expect(savedOn([row()], 's.test', [saved(), saved(), saved({ list: 'two' as ListId })])).toEqual([['one', 'two']]);
  });
});

it('is read from the lines of all lists, and from what 1.9.0 put on a line that is still there', async () => {
  const c = await computer(), b = (await c.m.addList('B')).id, a = c.m.MAIN;
  const { savedOrders } = await import('../src/lib/orders');
  await c.on(a).save(line('1'), line('2', { orders: [{ id: 'A1', qty: 1 }, { id: 'A2', qty: 3 }] }));
  await c.on(b).save(line('3', { orders: [{ id: 'A3', qty: 1 }] }));
  const p = { site: 's.test', productId: '9', name: 'Hose', variants: [], seller: null, qty: 1 };
  await c.db(a).purchases.bulkPut([{ ...p, id: 'p1', orderId: 'A2', state: 'sorted', done: [{ line: '2' }] }, { ...p, id: 'p2', orderId: 'A4', state: 'sorted', done: [{ line: 'gone' }] }, { ...p, id: 'p3', orderId: 'A5', state: 'ignored' }] as any);
  expect((await savedOrders([a, b])).map((s) => [s.list, s.orderId, s.productId]).sort()).toEqual([[a, 'A1', '2'], [a, 'A2', '2'], [a, 'A2', '9'], [b, 'A3', '3']].sort());
});
