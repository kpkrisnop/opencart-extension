import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyExtracted } from '../src/lib/extracted';
import { mergeItem, toItem } from '../src/lib/merge';
import type { Item } from '../src/lib/schema';
import { PROPERTIES } from '../src/sinks/rows';
import { cell, NotionSim, plain } from './notion-sim';
import { computer, go, line, updated, type Computer } from './sync-client';

// Who saw the price: the name must always belong to the price beside it. docs/price-by-gallery-brief.md.

const BY = 'Price By';
let notion: NotionSim, ds: string;
beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 22, 3, 0, 10), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  notion = new NotionSim();
  ds = notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id;
  vi.stubGlobal('fetch', notion.fetch);
  return () => { vi.useRealTimers(); vi.unstubAllGlobals(); };
});
const minutes = (n: number) => vi.setSystemTime(Date.now() + n * 60_000);
const capture = (price: number | null, addedBy = '', id = '1'): Item => ({ ...toItem({ ...emptyExtracted(), name: 'Item ' + id, price, currency: 'THB', productId: id, qty: 1 }, { site: 's.test', capturedFrom: 'item', adapterVersion: null, addedBy }), id });
const named = (price: number, who: string, id = '1') => line(id, { price, ...(who && { priceBy: who }), priceHistory: [{ price, currency: 'THB', at: new Date().toISOString(), ...(who && { by: who }) }] });
/** Someone saves the product again on this computer. Returns the sync. */
const see = async (c: Computer, price: number | null, who = '', id = '1') => c.save(mergeItem((await c.item(id))!, capture(price, who, id), 'replace'));
const page = () => notion.of('1')[0]!;
const shown = () => [page().properties.Price.number, plain(page().properties[BY])];
const hand = (cells: Record<string, any>) => notion.edit(page().id, cells);
const has = async (c: Computer) => { const it = (await c.item('1'))!; return [it.price, it.priceBy]; };
const points = async (c: Computer) => (await c.item('1'))!.priceHistory.map((p) => [p.price, p.by]);
const writes = () => notion.calls.filter((c) => c.method === 'PATCH' || (c.method === 'POST' && c.path === '/pages'));
async function pair(it = named(100, 'Som')) {
  const a = await computer(), b = await computer();
  await a.connect(ds); await b.connect(ds);
  await go((await a.save(it))());
  await go(b.open());
  minutes(5);
  return [a, b] as const;
}
/** Everybody syncs twice; after that nobody writes any more, and nothing waits. */
async function settle(...all: Computer[]) {
  for (let i = 0; i < 2; i++) { minutes(3); for (const c of all) await go(c.open()); }
  notion.calls.length = 0;
  for (let i = 0; i < 3; i++) { minutes(3); for (const c of all) await go(c.open()); }
  expect(writes()).toEqual([]);
  for (const c of all) expect(await c.waiting()).toEqual([]);
}

describe('saving', () => {
  const again = (old: Item, fresh: Item) => { const it = mergeItem(old, fresh, 'replace'); return [it.price, it.priceBy, it.priceHistory.map((p) => [p.price, p.by])]; };
  it('a new line has the name with its price, and no name without a price', () => {
    expect(capture(100, 'Som')).toMatchObject({ priceBy: 'Som', priceHistory: [{ price: 100, by: 'Som' }] });
    expect(capture(null, 'Som')).not.toHaveProperty('priceBy');
    expect(capture(100)).not.toHaveProperty('priceBy');
    expect(capture(100).priceHistory[0]).not.toHaveProperty('by');
  });
  it('saved again: the new price has the new name, or none', () => {
    const old = capture(100, 'Som');
    expect(again(old, capture(80, 'Dad'))).toEqual([80, 'Dad', [[100, 'Som'], [80, 'Dad']]]);
    expect(again(old, capture(80))).toEqual([80, undefined, [[100, 'Som'], [80, undefined]]]);
    expect(again(old, capture(100))).toEqual([100, undefined, [[100, 'Som']]]);
  });
  it('another person seeing the same price is a point of its own; the same person within an hour is not', () => {
    const old = capture(100, 'Som');
    expect(again(old, capture(100, 'Dad'))).toEqual([100, 'Dad', [[100, 'Som'], [100, 'Dad']]]);
    expect(again(old, capture(100, 'Som'))).toEqual([100, 'Som', [[100, 'Som']]]);
  });
  it('a save that found no price keeps the price and its name', () => {
    expect(again(capture(100, 'Som'), capture(null, 'Dad'))).toEqual([100, 'Som', [[100, 'Som']]]);
  });
});

describe('two computers', () => {
  it('price and name arrive together, also a second price seen by the same person', async () => {
    const [a, b] = await pair();
    expect(shown()).toEqual([100, 'Som · 100']);
    expect(await has(b)).toEqual([100, 'Som']);
    await go((await see(a, 80, 'Dad'))());
    await go(b.open());
    expect(await has(b)).toEqual([80, 'Dad']);
    minutes(5);
    await go((await see(a, 70, 'Dad'))());
    await go(b.open());
    expect(await has(b)).toEqual([70, 'Dad']);
    expect(await points(b)).toEqual([[100, 'Som'], [80, 'Dad'], [70, 'Dad']]);
    await settle(a, b);
  });
  it('the same price seen by someone else sends only the name', async () => {
    const [a, b] = await pair();
    notion.calls.length = 0;
    const saved = mergeItem((await a.item('1'))!, capture(100, 'Dad'), 'replace');
    await a.edit('1', { priceBy: saved.priceBy, priceHistory: saved.priceHistory });
    await go(a.open());
    expect(writes().map((c) => Object.keys(c.body.properties))).toEqual([[BY]]);
    await go(b.open());
    expect(await has(b)).toEqual([100, 'Dad']);
    expect(await points(b)).toEqual([[100, 'Som'], [100, 'Dad']]);
    await settle(a, b);
  });
  it('a new price without a name clears the old name everywhere', async () => {
    const [a, b] = await pair();
    await go((await see(a, 80))());
    expect(shown()).toEqual([80, '']);
    await settle(a, b);
    for (const c of [a, b]) expect(await has(c)).toEqual([80, undefined]);
  });
  it.each([['Dad', 'Dad'], ['', undefined]])('a waiting local price stays with its own name (%s) against another one in Notion', async (who, by) => {
    const [a, b] = await pair();
    const send = await see(b, 90, who);
    await go((await see(a, 80, 'Som'))());
    await go(send());
    expect(shown()[0]).toBe(90);
    await settle(a, b);
    for (const c of [a, b]) expect(await has(c)).toEqual([90, by]);
  });
  it('the same price saved again while someone else saved a new one: the new price keeps its own name', async () => {
    const [a, b] = await pair();
    const send = await see(b, 100, 'Dad');
    await b.m.db.items.update('1', { updatedAt: '2026-01-01T00:00:00.000Z' });
    await go((await see(a, 80, 'Som'))());
    await go(send());
    await settle(a, b);
    for (const c of [a, b]) expect(await has(c)).toEqual([80, 'Som']);
  });
  it.each([['another', 90, 'Dad'], ['the same', 100, 'Dad'], ['the same new', 80, 'Dad']])('someone saves a price between our read and our write of %s price', async (_, price, who) => {
    const [a, b] = await pair();
    let done = false;
    notion.after = async (method, path) => {
      if (done || method !== 'GET' || !path.startsWith('/pages/')) return; // the last request before the write
      done = true;
      hand({ Price: cell.number(80), [BY]: cell.text('Som · 80') });
      // As the computer that wrote it.
      await a.m.db.items.update('1', { price: 80, priceBy: 'Som' });
      const r = (await a.m.db.rows.get([ds, '1']))!;
      await a.m.db.rows.put({ ...r, seen: { ...r.seen, Price: '80', [BY]: '"Som · 80"' }, mine: { ...r.mine, Price: '80', [BY]: '"Som · 80"' } });
    };
    await go((await see(b, price, who))());
    expect(done).toBe(true);
    await settle(a, b);
    // Only the name was sent for the price that was there before: the later price wins, and its name returns.
    const want = price === 100 ? [80, 'Som'] : [price, who];
    for (const c of [a, b]) expect(await has(c)).toEqual(want);
    expect(shown()).toEqual([want[0], want[1] + ' · ' + want[0]]);
  });
  it.each([true, false])('a price whose answer never came (saved: %s) keeps its name, and someone else\'s later price keeps theirs', async (after) => {
    const [a, b] = await pair();
    notion.failures.push({ method: 'PATCH', path: /^\/pages\//, status: 502, after });
    await go((await see(b, 90, 'Dad'))());
    await settle(a, b);
    for (const c of [a, b]) expect(await has(c)).toEqual([90, 'Dad']);
    notion.failures.push({ method: 'PATCH', path: /^\/pages\//, status: 502, after });
    let done = false;
    notion.before = (method, path) => {
      if (done || method !== 'GET' || !path.startsWith('/pages/') || notion.failures.length) return; // the read after the lost answer
      done = true;
      hand({ Price: cell.number(70), [BY]: cell.text('Som · 70') });
    };
    await go((await see(b, 85, 'Dad'))());
    expect(done).toBe(true);
    await settle(a, b);
    for (const c of [a, b]) expect(await has(c)).toEqual([70, 'Som']);
  });
  it('someone else sees the old price while our new one is not confirmed: ours keeps its name', async () => {
    const [a, b] = await pair();
    notion.failures.push({ method: 'PATCH', path: /^\/pages\//, status: 502 });
    let done = false;
    notion.before = (method, path) => {
      if (done || method !== 'GET' || !path.startsWith('/pages/') || notion.failures.length) return;
      done = true;
      hand({ [BY]: cell.text('Mum · 100') });
    };
    await go((await see(b, 90, 'Dad'))());
    expect(done).toBe(true);
    await settle(a, b);
    for (const c of [a, b]) expect(await has(c)).toEqual([90, 'Dad']);
  });
});

describe('changed by hand in Notion', () => {
  it('price and name', async () => {
    const [a, b] = await pair();
    hand({ Price: cell.number(80), [BY]: cell.text('Dad') });
    await settle(a, b);
    for (const c of [a, b]) { expect(await has(c)).toEqual([80, 'Dad']); expect(await points(c)).toEqual([[100, 'Som'], [80, 'Dad']]); }
    expect(shown()).toEqual([80, 'Dad · 80']); // so that a later change of only the price shows
  });
  it.each(['Dad · 1,290', 'Dad · ฿1290', 'Dad · 1290 THB', 'Dad · 1,290.00 บาท', 'Dad ·1290'])('a price typed with the name is read: %s', async (typed) => {
    const [a, b] = await pair();
    hand({ Price: cell.number(1290), [BY]: cell.text(typed) });
    await settle(a, b);
    for (const c of [a, b]) expect(await has(c)).toEqual([1290, 'Dad']);
    hand({ Price: cell.number(80) });
    await settle(a, b);
    for (const c of [a, b]) expect(await has(c)).toEqual([80, undefined]);
  });
  it('only the price: the name is unknown, also on a new computer, and nobody writes', async () => {
    const [a, b] = await pair();
    hand({ Price: cell.number(80) });
    notion.calls.length = 0;
    const c = await computer();
    await c.connect(ds);
    for (const x of [a, b, c]) { await go(x.open()); expect(await has(x)).toEqual([80, undefined]); }
    expect(writes()).toEqual([]);
    expect(await points(a)).toEqual([[100, 'Som'], [80, undefined]]);
    await settle(a, b, c);
  });
  it('only the name, or the name cleared', async () => {
    const [a, b] = await pair();
    hand({ [BY]: cell.text('Dad') });
    await settle(a, b);
    for (const c of [a, b]) expect(await has(c)).toEqual([100, 'Dad']);
    hand({ [BY]: cell.text('') });
    await settle(a, b);
    for (const c of [a, b]) expect(await has(c)).toEqual([100, undefined]);
    expect(shown()).toEqual([100, '']);
  });
  it('the price cleared, a name typed first, then a price', async () => {
    const [a, b] = await pair();
    hand({ Price: cell.number(null) });
    await settle(a, b);
    for (const c of [a, b]) expect(await has(c)).toEqual([null, undefined]);
    hand({ [BY]: cell.text('Dad') });
    await settle(a, b);
    expect(shown()).toEqual([null, 'Dad']);
    hand({ Price: cell.number(60) });
    await settle(a, b);
    for (const c of [a, b]) expect(await has(c)).toEqual([60, 'Dad']);
  });
  it('a price that cannot be used changes neither price nor name', async () => {
    const [a, b] = await pair();
    hand({ Price: cell.number(-5) });
    await settle(a, b);
    for (const c of [a, b]) expect(await has(c)).toEqual([100, 'Som']);
  });
  it('a price below zero, saved from a page that was read wrong, is sent once', async () => {
    const [a, b] = await pair();
    await go((await see(a, -5, 'Dad'))());
    await settle(a, b);
    expect(shown()).toEqual([-5, 'Dad · -5']);
    expect(await has(a)).toEqual([-5, 'Dad']);
  });
  it('names with odd characters come back as they are', async () => {
    const it = { ...named(12.5, 'Som · 2'), id: '1' };
    const [a, b] = await pair(it);
    await settle(a, b);
    expect(await has(b)).toEqual([12.5, 'Som · 2']);
  });
});

describe('beside OpenCart 1.3.0, which does not know the column', () => {
  it('its new price has no name, its old price keeps one, and nobody sends back and forth', async () => {
    const [a, b] = await pair();
    const old = await computer({}, BY);
    await old.connect(ds);
    await go(old.open());
    minutes(5);
    await go((await see(old, 80))());
    expect(shown()).toEqual([80, 'Som · 100']);
    await settle(a, b, old);
    for (const c of [a, b]) expect(await has(c)).toEqual([80, undefined]);
    await go((await see(a, 75, 'Dad'))());
    await settle(a, b, old);
    for (const c of [a, b]) expect(await has(c)).toEqual([75, 'Dad']);
    expect((await old.item('1'))!.price).toBe(75);
    minutes(90);
    await go((await see(old, 75))()); // the price Dad saw as well
    await settle(a, b, old);
    for (const c of [a, b]) expect(await has(c)).toEqual([75, 'Dad']);
  });
  it('the column is added once to its database; earlier lines get no name, and a waiting price brings its own', async () => {
    const { [BY]: _, ...before } = PROPERTIES;
    ds = notion.addSource({ Name: { title: {} }, ...before }).id;
    const old = await computer({}, BY);
    await old.connect(ds);
    await go((await old.save(line('1', { addedBy: 'Som' }), line('2', { addedBy: 'Som' })))());
    minutes(5);
    const a = await updated(old);
    await go((await see(a, 80, 'Dad', '2'))());
    const b = await computer();
    await b.connect(ds);
    await settle(a, b);
    for (const c of [a, b]) { expect(await has(c)).toEqual([100, undefined]); expect(await c.item('2')).toMatchObject({ price: 80, priceBy: 'Dad' }); }
    expect(notion.sources.get(ds)!.columns.filter((c) => c.name === BY)).toHaveLength(1);
  });
});

it('the first sync after the update does not ask for every row, and still fills the new column', async () => {
  const { [BY]: _, ...before } = PROPERTIES;
  ds = notion.addSource({ Name: { title: {} }, ...before }).id;
  const old = await computer({}, BY);
  await old.connect(ds);
  await go((await old.save(...Array.from({ length: 300 }, (_, i) => line('n' + i))))());
  minutes(5);
  const a = await updated(old);
  await a.m.db.items.update('n7', { priceBy: 'Dad' });
  notion.calls.length = 0;
  await go(a.open());
  expect(notion.calls.length).toBeLessThan(20);
  expect(plain(notion.of('n7')[0]!.properties[BY])).toBe('Dad · 100');
  await settle(a);
});

describe('columns changed by hand', () => {
  it('the price column renamed: names are neither mixed up nor sent back and forth; back again, both arrive', async () => {
    const [a, b] = await pair();
    const s = notion.sources.get(ds)!;
    notion.renameColumn(s, 'Price', 'Cost');
    await go((await see(a, 80, 'Dad'))());
    minutes(5);
    for (let i = 0; i < 3; i++) for (const c of [a, b]) await go(c.open());
    notion.calls.length = 0;
    for (const c of [a, b]) await go(c.open());
    expect(writes()).toEqual([]);
    expect(await has(b)).toEqual([100, 'Som']);
    notion.renameColumn(s, 'Cost', 'Price');
    await settle(a, b);
    for (const c of [a, b]) expect(await has(c)).toEqual([80, 'Dad']);
  });
  it('the name column renamed while only the price arrives: unknown until it is back', async () => {
    const [a, b] = await pair();
    const s = notion.sources.get(ds)!;
    notion.renameColumn(s, BY, 'Who');
    await go((await see(a, 80, 'Dad'))());
    await go(b.open());
    expect(await has(b)).toEqual([80, undefined]);
    expect(await b.waiting()).toEqual([]);
    notion.renameColumn(s, 'Who', BY);
    await settle(a, b);
    for (const c of [a, b]) expect(await has(c)).toEqual([80, 'Dad']);
  });
  it('the name column deleted and added again is filled in', async () => {
    const [a, b] = await pair();
    notion.deleteColumn(notion.sources.get(ds)!, BY);
    await go(a.m.adoptDatabase(notion.token, { id: ds, title: 'OpenCart' }));
    await settle(a, b);
    expect(shown()).toEqual([100, 'Som · 100']);
    for (const c of [a, b]) expect(await has(c)).toEqual([100, 'Som']);
  });
});

// Two computers, one with 1.3.0 and a person in Notion, with lost answers: a name never stands beside a price that person did not see.
describe('any order of prices', () => {
  it.each(Array.from({ length: 40 }, (_, i) => i + 1))('seed %i', async (seed) => {
    let x = seed * 7919;
    const rnd = (n: number) => { x = (x * 1103515245 + 12345) % 2147483648; return Math.floor((x / 2147483648) * n); };
    const a = await computer(), b = await computer(), old = await computer({}, BY), all = [a, b, old], people = ['Som', 'Dad', ''];
    for (const c of all) await c.connect(ds);
    const saw = new Set(['Som 100']);
    await go((await a.save(named(100, 'Som')))());
    for (const c of all) await go(c.open());
    const check = async () => {
      for (const c of [a, b]) {
        const it = (await c.item('1'))!;
        for (const p of [{ price: it.price, by: it.priceBy }, ...it.priceHistory]) if (p.by) expect([...saw]).toContain(p.by + ' ' + p.price);
      }
    };
    for (let step = 0; step < 30; step++) {
      const c = all[rnd(3)]!, price = 70 + 10 * rnd(4), who = c === old ? '' : people[rnd(3)]!, what = rnd(7);
      if (!rnd(3)) notion.failures.push({ method: 'PATCH', path: /^\/pages\//, status: [429, 502][rnd(2)]!, after: rnd(2) === 1 });
      if (notion.failures.at(-1)?.status === 429) notion.failures.at(-1)!.after = false;
      if (what < 3) { if (who) saw.add(who + ' ' + price); const send = await see(c, price, who); if (rnd(2)) await go(send()); }
      else if (what === 3) hand({ Price: cell.number(price) });
      else if (what === 4) {
        saw.add('Mum ' + price);
        // Typed without its price, a name says whose it is only until the price changes again: someone has to read it before.
        const bare = rnd(2) === 1;
        hand({ Price: cell.number(price), [BY]: cell.text(bare ? 'Mum' : 'Mum · ' + price) });
        if (bare) { notion.failures = []; await go(a.open()); }
      } else if (what === 5) hand({ [BY]: cell.text('') });
      else await go(c.open());
      await check();
      if (rnd(2)) minutes(rnd(4));
    }
    notion.failures = [];
    minutes(6);
    await settle(...all);
    await check();
    expect(await has(b)).toEqual(await has(a));
    expect((await old.item('1'))!.price).toBe((await a.item('1'))!.price);
    const late = await computer();
    await late.connect(ds);
    await go(late.open());
    expect(await has(late)).toEqual(await has(a));
    await go((await see(b, 65, 'Dad'))());
    await settle(...all);
    expect(await has(a)).toEqual([65, 'Dad']);
  });
});
