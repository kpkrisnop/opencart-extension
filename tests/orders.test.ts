import { describe, expect, it, vi } from 'vitest';
import { emptyExtracted } from '../src/lib/extracted';
import { combine, mergeItem, toItem } from '../src/lib/merge';
import type { Item } from '../src/lib/schema';
import { PROPERTIES } from '../src/sinks/rows';
import { cell, NotionSim } from './notion-sim';
import { computer, full, go } from './sync-client';

const LATER = '2026-12-10T00:00:00.000Z';
let n = 0;
const line = (o: Partial<Item> = {}): Item => ({ ...toItem({ ...emptyExtracted(), name: 'Lamp', price: 100, currency: 'THB', url: 'https://s.test/p/1', productId: '1', qty: 2, seller: 'Shop A' }, { site: 's.test', capturedFrom: 'cart', adapterVersion: null, addedBy: 'Nid', tags: ['desk'], project: 'P', notes: 'mine', now: '2026-12-01T00:00:00.000Z' }), id: 'L' + ++n, ...o });

describe('the orders of a line stay', () => {
  const orders = [{ id: 'A', qty: 4 }];
  it('when it is saved again from a page, and when equal lines are combined', () => {
    expect(mergeItem(line({ orders }), line(), 'add').orders).toEqual(orders);
    const other = [{ id: 'B', qty: 1 }];
    expect(combine(line({ orders }), line({ orders: other }), true, LATER).orders).toEqual([...orders, ...other]);
    expect(combine(line({ orders }), line({ orders }), true, LATER).orders).toEqual([...orders, ...orders]); // the quantities are added too
    expect(combine(line({ orders }), line({ orders: [...orders, ...other] }), false, LATER).orders).toEqual([...orders, ...other]);
    const l = line();
    expect(combine(l, l, false, LATER)).toBe(l);
  });
  it('in a move, in a backup, and when a backup meets a line that lost them', async () => {
    const c = await computer(), b = (await c.m.addList('B')).id;
    await c.save(full('1', { status: 'bought', orders }));
    await c.m.moveItems(c.m.MAIN, b, ['1']);
    const [moved] = await c.on(b).items();
    expect(moved!.orders).toEqual(orders);
    const { orders: _, ...lost } = moved!;
    for (const updatedAt of [moved!.updatedAt, LATER, '2026-01-01T00:00:00.000Z']) {
      await c.save({ ...lost, updatedAt });
      expect(await c.m.importItems(JSON.stringify([moved]))).toMatchObject({ updated: 1 });
      expect(await c.item(moved!.id)).toMatchObject({ orders, status: 'bought' });
      expect(await c.m.importItems(JSON.stringify([moved]))).toMatchObject({ unchanged: 1 });
    }
    // A newer file from another computer, which does not know the order.
    await c.m.importItems(JSON.stringify([{ ...lost, notes: 'theirs', updatedAt: '2026-12-24T00:00:00.000Z' }]));
    expect(await c.item(moved!.id)).toMatchObject({ orders, notes: 'theirs' });
  });
  it('in a sync, also when someone edits the row in Notion', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 21, 3, 0, 10), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const notion = new NotionSim(), ds = notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id, c = await computer();
      vi.stubGlobal('fetch', notion.fetch);
      await c.connect(ds);
      await go((await c.save(full('1', { status: 'bought', orders })))());
      vi.setSystemTime(Date.now() + 5 * 60_000);
      notion.edit(notion.of('1')[0]!.id, { Notes: cell.text('from Notion') });
      await go(c.open());
      expect(await c.item('1')).toMatchObject({ notes: 'from Notion', orders });
    } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
  });
});
