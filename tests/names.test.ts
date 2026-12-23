import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { toJSON } from '../src/lib/export';
import type { Item } from '../src/lib/schema';
import { cell, NotionSim } from './notion-sim';
import { computer, go, line } from './sync-client';

// The first name on a computer: which of the lines saved before get it.

let notion: NotionSim;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: Date.parse('2026-12-23T08:00:00Z') });
  notion = new NotionSim();
  vi.stubGlobal('fetch', notion.fetch);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const names = async (c: Awaited<ReturnType<typeof computer>>) => Object.fromEntries((await c.items()).map((i) => [i.id, [i.addedBy, i.priceBy]]));

it('fills "added by", and the price name only where the price was read from a page here', async () => {
  const c = await computer();
  const history = [{ price: 120, currency: 'THB', at: '2026-12-01T00:00:00.000Z' }, { price: 100, currency: 'THB', at: '2026-12-02T00:00:00.000Z' }];
  await c.save(line('read', { priceHistory: history }), line('no-price', { price: null, priceHistory: [] }), line('other-price', { price: 90 }), line('named', { addedBy: 'Nid', priceBy: 'Nid' }), line('seen', { priceBy: 'Nid' }));
  const before = await c.item('read');
  expect(await c.m.countUnnamed()).toBe(3);
  expect(await c.m.nameItems('Som')).toBe(3);
  expect(await names(c)).toEqual({ read: ['Som', 'Som'], 'no-price': ['Som', undefined], 'other-price': ['Som', undefined], named: ['Nid', 'Nid'], seen: [undefined, 'Nid'] });
  expect(await c.item('read')).toEqual({ ...before, addedBy: 'Som', priceBy: 'Som', priceHistory: [history[0], { ...history[1], by: 'Som' }] });
  expect(await c.m.countUnnamed()).toBe(0);
});

it('leaves lines that were ever in Notion alone, also after Disconnect; a line never sent gets its name and brings it along', async () => {
  const c = await computer(), ds = notion.addSource({ Name: { title: {} }, 'Item ID': { rich_text: {} } }).id;
  notion.addRow(ds, { Name: cell.title('Theirs'), 'Item ID': cell.text('theirs') });
  await c.connect(ds);
  await go((await c.save(line('sent')))());
  await c.m.clearConfig();
  await c.save(line('later'));
  expect(await c.m.countUnnamed()).toBe(1);
  expect(await c.m.nameItems('Som')).toBe(1);
  expect(await names(c)).toEqual({ later: ['Som', 'Som'], sent: [undefined, undefined], theirs: [undefined, undefined] });
  await c.connect(ds);
  await go(c.open());
  expect(notion.of('later')[0]!.properties['Price By'].rich_text[0].plain_text).toBe('Som · 100');
  expect(notion.of('sent')[0]!.properties['Added By'].rich_text).toEqual([]);
});

it('leaves a line alone whose row may have been made in Notion, and lines from a file', async () => {
  const c = await computer(), ds = notion.addSource({ Name: { title: {} } }).id;
  await c.connect(ds);
  notion.failures.push({ method: 'POST', path: /^\/pages$/, status: 500 });
  await go((await c.save(line('unsure')))());
  expect(notion.rows()).toHaveLength(0);
  expect(await c.m.db.rows.count()).toBe(0);
  await c.m.importItems(toJSON([line('file')] as Item[]));
  expect(await c.m.nameItems('Som')).toBe(0);
  expect(await names(c)).toEqual({ unsure: [undefined, undefined], file: [undefined, undefined] });
});

it('an empty name is never stored', async () => {
  const c = await computer({ yourName: 'Som' });
  await expect(c.m.setYourName('  ')).rejects.toThrow('empty');
  expect(await c.m.getYourName()).toBe('Som');
});

it('naming at any moment of a sync loses nothing: both computers and Notion agree afterwards', async () => {
  const words = (p: any) => p.properties['Added By'].rich_text.map((t: any) => t.plain_text).join('');
  let named = 0;
  for (let at = 0; at <= 4000; at += 200) {
    notion = new NotionSim();
    vi.stubGlobal('fetch', notion.fetch);
    const a = await computer(), b = await computer({ yourName: 'Nid' }), ds = notion.addSource({ Name: { title: {} } }).id;
    await b.connect(ds);
    await go((await b.save(line('theirs', { addedBy: 'Nid', priceBy: 'Nid' }), line('anon')))());
    await a.connect(ds);
    await a.save(line('mine', { status: 'bought' }), line('mine2'));
    const sync = a.open();
    await vi.advanceTimersByTimeAsync(at);
    named += await a.m.nameItems('Som');
    await go(sync);
    await go((await a.edit('mine2', { qty: 5 }))());
    await go(a.open());
    await go(b.open());
    for (const id of ['mine', 'mine2', 'theirs', 'anon']) {
      const seen = async (c: typeof a) => { const i = (await c.item(id))!; return [i.addedBy, i.priceBy, i.status, i.qty]; };
      expect(await seen(a), `${id} at ${at}`).toEqual(await seen(b));
      expect(notion.of(id).map(words)).toEqual([(await a.item(id))!.addedBy ?? '']);
    }
    expect((await a.item('mine'))!.status).toBe('bought');
    expect(await names(a)).toMatchObject({ theirs: ['Nid', 'Nid'], anon: [undefined, undefined] });
    expect(await a.waiting()).toEqual([]);
  }
  expect(named).toBeGreaterThan(0);
});

it('a file imported by an older version left no note: its lines are counted, so the box asks who saved them', async () => {
  const c = await computer();
  await c.m.importItems(toJSON([line('file')]));
  expect(await c.m.countUnnamed()).toBe(0);
  await c.local.remove('imported');
  expect(await c.m.countUnnamed()).toBe(1);
});
