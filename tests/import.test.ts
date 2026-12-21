import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type { OpenCartDB } from '../src/lib/db';
import { toJSON } from '../src/lib/export';
import { emptyExtracted } from '../src/lib/extracted';
import { importItems } from '../src/lib/import';
import { toItem } from '../src/lib/merge';
import type { Item } from '../src/lib/schema';
import { name, open, v1Database } from './fixtures/v1/database';

describe('JSON import', () => {
  const v2 = (productId: string, o: Partial<Item> = {}): Item => ({ ...toItem({ ...emptyExtracted(), name: 'Item ' + productId, price: 5, currency: 'THB', url: 'https://s.test/' + productId, productId, variants: [{ name: 'Color', value: 'Red' }], specs: { Weight: '1 kg' }, qty: 2 }, { site: 's.test', capturedFrom: 'item', adapterVersion: null, tags: ['t'], project: 'P', now: '2026-12-01T00:00:00.000Z' }), ...o });
  const all = (d: OpenCartDB) => d.items.orderBy('id').toArray();

  it('export, then import into an empty profile: identical items; again: nothing changes', async () => {
    const at = name();
    await v1Database(at);
    const from = await open(at);
    await from.items.bulkPut([v2('new', { aliases: ['a'], notes: 'n' }), v2('second', { status: 'bought' })]);
    const to = await open(name());
    const text = toJSON(await from.items.toArray());
    const r = await importItems(text, to);
    expect(r).toMatchObject({ added: 13, updated: 0, unchanged: 0, rejected: [] });
    expect(r.changed).toHaveLength(13);
    expect(await all(to)).toEqual(await all(from));
    expect(await importItems(text, to)).toEqual({ added: 0, updated: 0, unchanged: 13, rejected: [], changed: [] });
    expect(await all(to)).toEqual(await all(from));
  });
  it('a V1 export gives what the migration gives', async () => {
    const at = name();
    const before = await v1Database(at);
    const to = await open(name());
    expect(await importItems(JSON.stringify(before), to)).toMatchObject({ added: 11, rejected: [] });
    expect(await all(to)).toEqual(await all(await open(at)));
  });
  it('the newer updatedAt wins, also across time zones', async () => {
    const d = await open(name());
    const mine = v2('1', { notes: 'mine', updatedAt: '2026-12-10T00:00:00.000Z' });
    await d.items.put(mine);
    const put = (updatedAt: string) => importItems(JSON.stringify([{ ...mine, notes: 'file', updatedAt }]), d);
    expect(await put('2026-12-10T06:00:00+07:00')).toMatchObject({ unchanged: 1, updated: 0 }); // an hour older
    expect((await d.items.get(mine.id))!.notes).toBe('mine');
    expect(await put('2026-12-11T00:00:00.000Z')).toMatchObject({ updated: 1, changed: [mine.id] });
    expect((await d.items.get(mine.id))!.notes).toBe('file');
  });
  it('bad rows are skipped with the reason, good ones are kept', async () => {
    const d = await open(name());
    const bad = [{ ...v2('js'), url: 'javascript:alert(1)' }, { ...v2('img'), images: ['data:text/html,x'] }, { ...v2('qty'), qty: '2' }, { ...v2('st'), status: 'x' }, { ...v2('at'), updatedAt: 'soon' }, null, 'x', { id: '' }];
    const r = await importItems(JSON.stringify([...bad, v2('ok')]), d);
    expect(r.added).toBe(1);
    expect(r.rejected.map((x) => x.row)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(r.rejected.slice(0, 3).map((x) => [x.name, x.why.split(':')[0]])).toEqual([['Item js', 'url'], ['Item img', 'images.0'], ['Item qty', 'qty']]);
    expect(await d.items.count()).toBe(1);
  });
  it('refuses a file that is not an export', async () => {
    const d = await open(name());
    await expect(importItems('id,site,name', d)).rejects.toThrow('not a JSON file');
    await expect(importItems('{"a":1}', d)).rejects.toThrow('not an OpenCart export');
  });
});
