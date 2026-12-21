import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { saveItems } from '../src/lib/db';
import { emptyExtracted } from '../src/lib/extracted';
import { toItem } from '../src/lib/merge';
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
  it('a new capture of the same choice finds the migrated line', async () => {
    const at = name();
    await v1Database(at);
    const d = await open(at);
    const again = toItem({ ...emptyExtracted(), name: 'Item named', productId: 'named', variants: [{ name: 'Color', value: 'Red' }, { name: 'Size', value: '42 EU' }], qty: 1 }, { site: 's.test', capturedFrom: 'item', adapterVersion: null });
    expect((await saveItems([again], {}, d)).duplicates).toMatchObject([{ existing: { productId: 'named', qty: 3 } }]);
  });
});
