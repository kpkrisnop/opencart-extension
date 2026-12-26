import 'fake-indexeddb/auto';
import { beforeAll, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { loadAdapters, SHOPS_KEY } from '../src/lib/adapters';
import { OpenCartDB, saveItems } from '../src/lib/db';
import { emptyExtracted, type Extracted } from '../src/lib/extracted';
import { importItems } from '../src/lib/import';
import { productKey, toItem } from '../src/lib/merge';
import { saveWith } from './answers';
import { FIELDS, merge, type Page } from '../src/sinks/rows';

// Invented shops: whether a real one has the option is its own business.
const SITE = 'pipes.example', PLAIN = 'lamps.example', KEY = `${SITE}:60434030`;
const size = [{ name: 'ขนาด (นิ้ว)', value: '1/2' }];
const save = (o: Partial<Extracted>, capturedFrom: 'item' | 'cart' = 'item', site = SITE) =>
  toItem({ ...emptyExtracted(), name: 'ท่อ PVC', productId: '60434030', qty: 1, ...o }, { site, capturedFrom, adapterVersion: null });
beforeAll(async () => {
  const shop = { site: SITE, version: 1, idPerVariant: true, pages: [{ type: 'item', match: '.', fields: {} }] };
  await fakeBrowser.storage.local.set({ [SHOPS_KEY]: { downloaded: [shop], problems: {} } });
  await loadAdapters();
});
let n = 0;
const fresh = () => new OpenCartDB('id-per-variant-' + n++);

describe('a shop whose product id names the size (idPerVariant)', () => {
  it('asks when the cart holds a product saved from its own page, and keeps the size', async () => {
    const d = fresh();
    await saveItems([save({ variants: size })], {}, d);
    const cart = save({ qty: 2 }, 'cart');
    expect((await saveItems([cart], {}, d)).duplicates).toMatchObject([{ productKey: KEY, lines: [{ variants: size }] }]);
    await saveWith([cart], 'update', d);
    expect(await d.items.toArray()).toMatchObject([{ qty: 2, status: 'in-cart', variants: size }]);
  });
  it('a line without its size gets it from the product page', async () => {
    const d = fresh();
    await saveItems([save({})], {}, d);
    await saveWith([save({ variants: size })], 'replace', d);
    expect(await d.items.toArray()).toMatchObject([{ variants: size }]);
  });
  it('another size has another id, so it is another line', async () => {
    const d = fresh();
    const r = await saveItems([save({ variants: size }), save({ productId: '60434031', variants: [{ name: 'ขนาด (นิ้ว)', value: '3/4' }] })], {}, d);
    expect(r.saved).toHaveLength(2);
  });
  it('without a product id the choice still counts; other shops are unchanged', () => {
    expect(productKey(SITE, 'unknown', size)).not.toBe(productKey(SITE, 'unknown', []));
    expect(productKey(PLAIN, '1', size)).not.toBe(productKey(PLAIN, '1', []));
  });
  it('an id made from the address or the name is not the shop\'s id: two sizes stay two lines', async () => {
    for (const id of ['u1flzlk3', 'n1flzlk3', '']) expect(productKey(SITE, id, size)).not.toBe(productKey(SITE, id, [{ name: null, value: '3/4' }]));
  });
  it('a second opening writes nothing', async () => {
    const d = fresh();
    await d.items.put({ ...save({ variants: size }), productKey: KEY + ':vzehsx' });
    d.close();
    const second = new OpenCartDB(d.name);
    await second.items.count();
    second.close();
    const third = new OpenCartDB(d.name);
    let writes = 0;
    third.items.hook('updating', () => { writes++; });
    expect((await third.items.toArray())[0]!.productKey).toBe(KEY);
    expect(writes).toBe(0);
  });
  it('a row from Notion gets the same key, also a V1 row, with or without its Product ID and Variant', () => {
    const page = (it: ReturnType<typeof save>, drop: string[] = []): Page => ({
      id: 'p', itemId: it.id, created: it.createdAt, edited: it.updatedAt, trashed: false,
      cells: Object.fromEntries(FIELDS.filter((f) => !drop.includes(f.column)).map((f) => [f.column, f.out(it)])),
    });
    const line = save({ variants: size, url: 'https://www.pipes.example/x-60434030' });
    const v1 = { ...line, id: KEY + ':vzehsx' };
    for (const p of [page(line), page(v1), page(v1, ['Product ID']), page(v1, ['Product ID', 'Variant'])])
      expect(merge(undefined, undefined, p, 'ds').item).toMatchObject({ productKey: KEY, productId: '60434030' });
  });
  it('lines saved before get the new key on opening: nothing else changes, two existing lines stay two', async () => {
    const d = fresh();
    const old = { ...save({ variants: size }), productKey: KEY + ':vzehsx' };
    const v1 = { ...save({ variants: size }), id: KEY + ':vzehsx', productKey: KEY + ':vzehsx' };
    const other = { ...save({ variants: size }, 'item', PLAIN), productKey: PLAIN + ':kept' };
    await d.items.bulkPut([old, v1, other]);
    d.close();
    const again = new OpenCartDB(d.name);
    expect(await again.items.get(old.id)).toEqual({ ...old, productKey: KEY });
    expect(await again.items.get(v1.id)).toEqual({ ...v1, productKey: KEY });
    expect(await again.items.get(other.id)).toEqual(other);
  });
  it('an imported file gets the new key too, also for a V1 line', async () => {
    const d = fresh();
    const v1 = { ...save({ variants: size }), id: KEY + ':vzehsx', productKey: KEY + ':vzehsx' };
    await importItems(JSON.stringify([v1]), d);
    expect((await d.items.get(v1.id))!.productKey).toBe(KEY);
  });
});
