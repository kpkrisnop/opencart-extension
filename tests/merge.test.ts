import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { OpenCartDB, saveItems } from '../src/lib/db';
import { emptyExtracted } from '../src/lib/extracted';
import { productKey, toItem, variantKey } from '../src/lib/merge';
import type { Item } from '../src/lib/schema';
import { parseVariants, variantText } from '../src/lib/variants';
import { itemId as v1ItemId } from './fixtures/v1/merge';

const ex = (o: object) => ({ ...emptyExtracted(), name: 'Speaker', url: 'https://x/item/1.html', productId: '1', price: 100, currency: 'THB', qty: 1, ...o });
const red = [{ name: 'Color', value: 'Red' }];

describe('variantKey', () => {
  it('ignores "Label:" prefixes, case and spacing', () => {
    expect(variantKey('Color: Atom Voice')).toBe(variantKey('Atom Voice'));
    expect(variantKey('ขนาด (นิ้ว): 1/2')).toBe('1/2');
    expect(variantKey('2.1*1.7มม.,50 เซนติเมตร')).toBe('2.1*1.7มม.|50เซนติเมตร');
    expect(variantKey(null)).toBe('');
  });
  it('product keys: the same choice has one key, another choice has another', () => {
    const key = (value: string, name: string | null = null) => productKey('ae', '1', [{ name, value }]);
    expect(key('Red', 'Color')).toBe(key('red'));
    expect(key('Red')).not.toBe(key('Blue'));
    expect(productKey('ae', '1', [])).toBe('ae:1');
  });
  it.each([null, 'Red', 'Color: Red', 'Color: Red, Size: 42 EU', 'ขนาด (Size): 5*4 มม. , ยาว (length): 1 เมตร', '2.1*1.7มม.,50 เซนติเมตร', 'Ratio 1:10', 'Scale: 1:64', '5V:1A', 'Color:Red', 'Color: Red / Size: M', 'Color: Red; Size: M', 'Size: 1,5 mm', 'Set: A, B', 'Color: : odd'])
  ('gives the key V1 gave: %s', (label) => expect(productKey('s', '1', parseVariants(label))).toBe(v1ItemId('s', '1', label)));
  it('a cart text and the groups of an item page meet in one key', () => {
    expect(productKey('s', '1', [{ name: null, value: '5*4 มม.,1 เมตร' }])).toBe(productKey('s', '1', [{ name: 'ขนาด (Size)', value: '5*4 มม.' }, { name: 'ยาว (length)', value: '1 เมตร' }]));
  });
});

describe('variant text', () => {
  it.each([
    ['Color: Red, Size: 42 EU', [{ name: 'Color', value: 'Red' }, { name: 'Size', value: '42 EU' }]],
    ['Color: Red / Size: M', [{ name: 'Color', value: 'Red' }, { name: 'Size', value: 'M' }]],
    ['0.6 mm,50 cm', [{ name: null, value: '0.6 mm,50 cm' }]],
    ['Color: Red, large', [{ name: null, value: 'Color: Red, large' }]],
    ['Color:Red', [{ name: null, value: 'Color:Red' }]],
    ['Ratio 1:10', [{ name: null, value: 'Ratio 1:10' }]],
    ['', []], [null, []],
  ])('splits only clear "Name: value" parts: %s', (text, vs) => expect(parseVariants(text)).toEqual(vs));
  it('is shown as one line', () => {
    expect(variantText([...red, { name: null, value: 'XL' }])).toBe('Color: Red, XL');
    expect(variantText([])).toBe('');
  });
});

describe('toItem', () => {
  it('gives each line its own opaque id', () => {
    const make = () => toItem(ex({}), { site: 's', capturedFrom: 'item', adapterVersion: null });
    expect(make().id).not.toBe(make().id);
    expect(make().productKey).toBe('s:1');
  });
  it.each([null, 0, -1, NaN])('refuses to guess a quantity: %s', (qty) =>
    expect(() => toItem(ex({ qty }), { site: 's', capturedFrom: 'cart', adapterVersion: null })).toThrow('Fill in the quantity of "Speaker"'));
});

describe('what a page gives', () => {
  it('drops non-http links from page data', () => {
    const it1 = toItem(ex({ url: 'javascript:alert(1)', images: ['data:text/html,x', 'https://a/b.jpg'] }), { site: 's', capturedFrom: 'item', adapterVersion: null });
    expect(it1.url).toBe('');
    expect(it1.images).toEqual(['https://a/b.jpg']);
  });
  it('a row of an order: the number stays on the line, and without a product id or a link nothing is made up', () => {
    const it1 = toItem(ex({ url: '', productId: null, orderId: 'A1', qty: 2 }), { site: 's', capturedFrom: 'listing', adapterVersion: null, status: 'bought' });
    expect(it1).toMatchObject({ status: 'bought', productId: 'unknown', url: '', orders: [{ id: 'A1', qty: 2 }] });
    expect(toItem(ex({}), { site: 's', capturedFrom: 'cart', adapterVersion: null })).not.toHaveProperty('orders');
  });
});

describe('saveItems', () => {
  const line = (o: object = {}, meta: object = {}) => toItem(ex(o), { site: 's', capturedFrom: 'item', adapterVersion: null, ...meta });
  const store = async (...items: Item[]) => {
    const d = new OpenCartDB('test-' + Math.random());
    await d.items.bulkPut(items);
    return d;
  };

  it('the same product twice: two lines, and the first is what it was, letter for letter', async () => {
    const d = await store();
    await saveItems([line({ qty: 2 }, { project: 'A', tags: ['desk'], now: '2026-12-01T00:00:00Z' })], d);
    const first = JSON.stringify(await d.items.toArray());
    await saveItems([line({ qty: 3, price: 80, name: 'New name' }, { project: 'A', now: '2026-12-03T00:00:00Z' })], d);
    const [a, b] = await d.items.orderBy('updatedAt').toArray();
    expect(JSON.stringify([a])).toBe(first);
    expect(b).toMatchObject({ qty: 3, price: 80, name: 'New name', createdAt: '2026-12-03T00:00:00Z', priceHistory: [{ price: 80 }] });
    expect(b!.productKey).toBe(a!.productKey);
  });
  it.each(['want', 'in-cart', 'bought', 'dropped'] as const)('a line that is there with status %s is not touched by a cart or an order', async (status) => {
    const old = { ...line({ qty: 2 }), status }, d = await store(old);
    await saveItems([line({ qty: 5 }, { capturedFrom: 'cart' })], d);
    await saveItems([line({ qty: 5, orderId: 'A1' }, { capturedFrom: 'listing', status: 'bought' })], d);
    expect(await d.items.get(old.id)).toEqual(old);
    expect((await d.items.toArray()).filter((i) => i.id !== old.id).map((i) => i.status).sort()).toEqual(['bought', 'in-cart']);
  });
  it('a line is never written over, and of a save that fails nothing stays', async () => {
    const old = line(), d = await store(old);
    await expect(saveItems([line({ productId: '2' }), { ...line({ qty: 9 }), id: old.id }], d)).rejects.toThrow();
    expect(await d.items.toArray()).toEqual([old]);
  });
});

it('"Desk" and "desk" are one tag on a line; the first spelling stays', () => {
  const make = (tags: string[]) => toItem({ ...emptyExtracted(), name: 'x', qty: 1 }, { site: 's', capturedFrom: 'item', adapterVersion: null, tags });
  expect(make(['Desk', 'desk', 'iot']).tags).toEqual(['Desk', 'iot']);
});
