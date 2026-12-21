import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { OpenCartDB, saveItems } from '../src/lib/db';
import { emptyExtracted } from '../src/lib/extracted';
import { mergeItem, productKey, toItem, variantKey } from '../src/lib/merge';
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

describe('mergeItem', () => {
  it('keeps user data, takes fresh extraction, appends price points on change', () => {
    const a = toItem(ex({ variants: red, specs: { Weight: '1 kg' } }), { site: 'ae', capturedFrom: 'item', adapterVersion: 'ae@1', tags: ['desk'], project: 'Kitchen', now: '2026-12-01T00:00:00Z' });
    const b = toItem(ex({ variants: [{ name: null, value: 'Red' }], price: 90, qty: 3 }), { site: 'ae', capturedFrom: 'cart', adapterVersion: 'ae@1', tags: ['iot'], now: '2026-12-02T00:00:00Z' });
    expect(a.productKey).toBe(b.productKey);
    const m = mergeItem({ ...a, notes: 'mine', aliases: ['ลำโพง'] }, b, 'replace');
    expect(m).toMatchObject({ id: a.id, aliases: ['ลำโพง'], variants: red, specs: { Weight: '1 kg' } });
    expect(m.tags).toEqual(['desk', 'iot']);
    expect(m.project).toBe('Kitchen');
    expect(m.notes).toBe('mine');
    const typed = mergeItem(m, { ...b, notes: 'for the gate' }, 'replace');
    expect(typed.notes).toBe('mine\nfor the gate');
    expect(mergeItem(typed, { ...b, notes: 'for the gate' }, 'replace').notes).toBe('mine\nfor the gate');
    expect(m.price).toBe(90);
    expect(m.qty).toBe(3);
    expect(m.status).toBe('in-cart');
    expect(m.createdAt).toBe('2026-12-01T00:00:00Z');
    expect(m.priceHistory.map((p) => p.price)).toEqual([100, 90]);
    // The same price within the hour adds no point.
    const c = toItem(ex({ variants: red, price: 90 }), { site: 'ae', capturedFrom: 'item', adapterVersion: 'ae@1', now: '2026-12-02T00:10:00Z' });
    const m2 = mergeItem(m, c, 'add');
    expect(m2.qty).toBe(4);
    expect(m2.priceHistory).toHaveLength(2);
  });
  it('the quantity is added or replaced as the shopper chose, on item and cart pages alike', () => {
    const save = (from: 'item' | 'cart', qty: number) => toItem(ex({ qty }), { site: 's', capturedFrom: from, adapterVersion: null });
    for (const from of ['item', 'cart'] as const) {
      expect(mergeItem(save('cart', 4), save(from, 1), 'add').qty).toBe(5);
      expect(mergeItem(save('cart', 4), save(from, 1), 'replace').qty).toBe(1);
    }
  });
  it('drops non-http links from page data', () => {
    const it1 = toItem(ex({ url: 'javascript:alert(1)', images: ['data:text/html,x', 'https://a/b.jpg'] }), { site: 's', capturedFrom: 'item', adapterVersion: null });
    expect(it1.url).toBe('');
    expect(it1.images).toEqual(['https://a/b.jpg']);
  });
  it('bought/dropped status survives a re-capture', () => {
    const a = { ...toItem(ex({}), { site: 's', capturedFrom: 'item', adapterVersion: null }), status: 'bought' as const };
    expect(mergeItem(a, toItem(ex({}), { site: 's', capturedFrom: 'cart', adapterVersion: null }), 'replace').status).toBe('bought');
  });
});

describe('saveItems', () => {
  const line = (o: object = {}, meta: object = {}) => toItem(ex(o), { site: 's', capturedFrom: 'item', adapterVersion: null, ...meta });
  const store = async (...items: Item[]) => {
    const d = new OpenCartDB('test-' + Math.random());
    await d.items.bulkPut(items);
    return d;
  };

  it('an open line in the same project: nothing is written until there is an answer', async () => {
    const old = { ...line({ qty: 2 }, { project: 'A', tags: ['desk'], now: '2026-12-01T00:00:00Z' }), notes: 'mine', aliases: ['x'] };
    const d = await store(old);
    const fresh = () => line({ qty: 3, price: 80 }, { project: 'A', now: '2026-12-03T00:00:00Z' });
    const other = () => line({ productId: '2' }, { project: 'A' });
    const res = await saveItems([fresh(), other()], {}, d);
    expect(res.saved).toEqual([]);
    expect(res.duplicates).toMatchObject([{ productKey: 's:1', existing: { id: old.id }, fresh: { qty: 3 }, answers: ['add', 'replace'] }]);
    expect(await d.items.toArray()).toEqual([old]); // also not the row that was no duplicate, or a repeat would add it twice

    const added = await saveItems([fresh(), other()], { 's:1': 'add' }, d);
    expect(added.duplicates).toEqual([]);
    expect(added.saved.map((s) => s.merged)).toEqual([true, false]);
    expect(await d.items.get(old.id)).toMatchObject({ qty: 5, price: 80, tags: ['desk'], notes: 'mine', aliases: ['x'], status: 'want', project: 'A', priceHistory: [{ price: 100 }, { price: 80 }] });
    await saveItems([fresh()], 'replace', d);
    expect((await d.items.get(old.id))!.qty).toBe(3);
    expect(await d.items.count()).toBe(2);
  });
  it('"separate" is no answer when the line is in the same project', async () => {
    const d = await store(line({}, { project: 'A' }));
    expect((await saveItems([line({}, { project: 'A' })], 'separate', d)).duplicates).toHaveLength(1);
    expect(await d.items.count()).toBe(1);
  });
  it('another project, or only bought and dropped lines: a new line', async () => {
    const d = await store(line({}, { project: 'A' }), { ...line({}, { project: 'B' }), status: 'bought' }, { ...line({}, { project: 'B' }), status: 'dropped' }, line());
    const res = await saveItems([line({}, { project: 'B' })], {}, d);
    expect(res).toMatchObject({ duplicates: [], saved: [{ merged: false }] });
    expect(await d.items.count()).toBe(5);
  });
  it('without a project, an open line in some project is a duplicate that may also stay separate', async () => {
    const old = line({ qty: 2 }, { project: 'A' });
    const d = await store(old);
    expect((await saveItems([line()], {}, d)).duplicates).toMatchObject([{ existing: { id: old.id }, answers: ['add', 'replace', 'separate'] }]);
    await saveItems([line()], 'add', d);
    expect(await d.items.toArray()).toMatchObject([{ id: old.id, qty: 3, project: 'A' }]);
    await saveItems([line()], 'separate', d);
    expect(await d.items.count()).toBe(2);
    // Now a line without a project exists: that one is meant, and "separate" makes no sense any more.
    expect((await saveItems([line()], {}, d)).duplicates).toMatchObject([{ existing: { project: null }, answers: ['add', 'replace'] }]);
  });
  it('a new line copies the aliases of the latest line of the product', async () => {
    const at = (day: string, aliases: string[]) => ({ ...line({}, { now: `2026-12-${day}T00:00:00Z` }), aliases, status: 'bought' as const });
    const d = await store(at('02', ['new']), at('01', ['old']));
    expect((await saveItems([line()], {}, d)).saved[0]!.item.aliases).toEqual(['new']);
  });
  it('two saves at the same moment cannot both make a line', async () => {
    const d = await store();
    const res = await Promise.all([saveItems([line()], {}, d), saveItems([line()], {}, d)]);
    expect(res.map((r) => r.duplicates.length).sort()).toEqual([0, 1]);
    expect(await d.items.count()).toBe(1);
  });
});

it('"Desk" and "desk" are one tag on a line; the spelling already there stays', () => {
  const make = (tags: string[]) => toItem({ ...emptyExtracted(), name: 'x', qty: 1 }, { site: 's', capturedFrom: 'item', adapterVersion: null, tags });
  expect(make(['Desk', 'desk', 'iot']).tags).toEqual(['Desk', 'iot']);
  expect(mergeItem(make(['Desk']), make(['desk', 'IoT']), 'add').tags).toEqual(['Desk', 'IoT']);
});
