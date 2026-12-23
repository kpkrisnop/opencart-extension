import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyExtracted } from '../src/lib/extracted';
import { mergeItem, toItem } from '../src/lib/merge';
import type { Item } from '../src/lib/schema';
import { PROPERTIES, toProperties } from '../src/sinks/rows';
import { cell, NotionSim, plain } from './notion-sim';
import { computer, go, line, updated, type Computer } from './sync-client';

// An edit that could not be sent and is taken back: what others changed in Notion meanwhile must then arrive after all.

let notion: NotionSim, ds: string;
beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 22, 3, 0, 10), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  notion = new NotionSim();
  ds = notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id;
  vi.stubGlobal('fetch', notion.fetch);
  return () => { vi.useRealTimers(); vi.unstubAllGlobals(); };
});
const minutes = (n: number) => vi.setSystemTime(Date.now() + n * 60_000);
const row = () => notion.of('1')[0]!;
const hand = (cells: Record<string, any>) => notion.edit(row().id, cells);
const writes = () => notion.calls.filter((c) => c.method === 'PATCH');
/** Notion refuses the next change of a row. */
const refuse = (o = {}) => notion.failures.push({ method: 'PATCH', path: /^\/pages\//, status: 403, ...o });
async function one(o: Partial<Item> = {}) {
  const b = await computer();
  await b.connect(ds);
  await go((await b.save(line('1', o)))());
  minutes(5);
  return b;
}
const CASES: [string, Partial<Item>, Partial<Item>, Record<string, any>][] = [
  ['status', { status: 'dropped' }, { status: 'bought' }, { Status: cell.select('bought') }],
  ['price', { price: 90 }, { price: 80 }, { Price: cell.number(80) }],
  ['quantity', { qty: 5 }, { qty: 7 }, { Qty: cell.number(7) }],
  ['notes', { notes: 'x' }, { notes: 'theirs' }, { Notes: cell.text('theirs') }],
  ['tags', { tags: ['x'] }, { tags: ['theirs'] }, { Tags: cell.tags('theirs') }],
  ['cleared project', { project: 'X' }, { project: null }, { Project: cell.select(null) }],
];

describe('an edit taken back before it was sent', () => {
  it.each(CASES)('%s: the value set in Notion meanwhile arrives', async (_, edit, theirs, cells) => {
    const b = await one(), before = (await b.item('1'))!;
    hand(cells);
    refuse();
    await go((await b.edit('1', edit))());
    expect(await b.item('1')).toMatchObject(edit); // kept, and still waiting
    expect(await b.waiting()).toEqual(['1']);
    await b.restart();
    minutes(30); // long after the last read
    await go((await b.edit('1', Object.fromEntries(Object.keys(edit).map((k) => [k, before[k as keyof Item]]))))());
    expect(await b.item('1')).toMatchObject(theirs);
    notion.calls.length = 0;
    minutes(5);
    await go(b.open());
    expect(writes()).toEqual([]);
    expect(await b.waiting()).toEqual([]);
  });
  it.each([true, false])('the same after a change without an answer (saved: %s)', async (after) => {
    const b = await one();
    hand({ Qty: cell.number(7) });
    let gets = 0; // the read that follows is refused too
    refuse({ status: 502, after });
    notion.before = (m, path) => { if (m === 'GET' && path.startsWith('/pages/') && !notion.failures.length && !gets++) notion.failures.push({ method: 'GET', path: /^\/pages\//, status: 403 }); };
    await go((await b.edit('1', { qty: 5 }))());
    expect(gets).toBe(1);
    await go((await b.edit('1', { qty: 1 }))());
    minutes(5);
    await go(b.open());
    // Saved: ours replaced theirs, and was then taken back. Not saved: theirs is still there.
    expect([(await b.item('1'))!.qty, row().properties.Qty.number]).toEqual(after ? [1, 1] : [7, 7]);
  });
  it('a cart saved again instead does not undo the "bought" either, also when the line was "want" before', async () => {
    const b = await one({ status: 'want' });
    hand({ Status: cell.select('bought') });
    refuse();
    await go((await b.edit('1', { status: 'dropped' }))());
    await go((await b.edit('1', { status: 'in-cart' }))());
    expect((await b.item('1'))!.status).toBe('bought');
    expect(row().properties.Status.select.name).toBe('bought');
  });
  it('an edit that stays is sent, as before', async () => {
    const b = await one();
    hand({ Qty: cell.number(7) });
    refuse();
    await go((await b.edit('1', { qty: 5 }))());
    await go(b.open());
    expect(row().properties.Qty.number).toBe(5);
    await go((await b.edit('1', { qty: 1 }))());
    expect(row().properties.Qty.number).toBe(1);
  });
  it('a value that cannot be used, or a column that is gone, costs no request on every pass', async () => {
    const b = await one();
    hand({ Qty: cell.number(0), Notes: cell.text('theirs') });
    refuse();
    await go((await b.edit('1', { qty: 5, notes: 'x' }))());
    notion.renameColumn(notion.sources.get(ds)!, 'Notes', 'Remarks');
    await go((await b.edit('1', { qty: 1, notes: '' }))());
    minutes(10);
    await go(b.m.requestSync());
    notion.calls.length = 0;
    minutes(1);
    await go(b.m.requestSync());
    expect(notion.calls).toHaveLength(2);
    expect(await b.item('1')).toMatchObject({ qty: 1, notes: '' });
    notion.renameColumn(notion.sources.get(ds)!, 'Remarks', 'Notes');
    await go(b.open());
    expect(await b.item('1')).toMatchObject({ qty: 1, notes: 'theirs' });
  });
});

it('lines that 1.3.0 left behind this way are corrected by the first sync after the update; an empty cell clears nothing', async () => {
  const { 'Price By': _, ...before } = PROPERTIES;
  ds = notion.addSource({ Name: { title: {} }, ...before }).id;
  const old = await computer({}, 'Price By');
  await old.connect(ds);
  await go((await old.save(line('1', { notes: 'keep' })))());
  minutes(5);
  hand({ Status: cell.select('bought'), Price: cell.number(80), Notes: cell.text('') });
  // As 1.3.0 stored it after "dropped", 90 and other notes were kept, not sent, and taken back.
  const r = (await old.m.db.rows.get([ds, '1']))!;
  await old.m.db.rows.put({ ...r, edited: row().last_edited_time, seen: { ...r.seen, Status: 'bought', Price: '80', Notes: '""' } });
  minutes(60);
  const b = await updated(old);
  await go(b.open());
  expect(await b.item('1')).toMatchObject({ status: 'bought', price: 80, notes: 'keep' });
  expect(await b.waiting()).toEqual([]);
});
it('a line put back "in cart" on purpose before the update, and not sent yet, stays that way', async () => {
  const { 'Price By': _, ...before } = PROPERTIES;
  ds = notion.addSource({ Name: { title: {} }, ...before }).id;
  const old = await computer({}, 'Price By');
  await old.connect(ds);
  await go((await old.save(line('1', { status: 'bought' })))());
  minutes(5);
  await old.edit('1', { status: 'in-cart' });
  const b = await updated(old);
  await go(b.open());
  expect((await b.item('1'))!.status).toBe('in-cart');
  expect(row().properties.Status.select.name).toBe('in-cart');
});

// Two computers and a person in Notion; changes are refused or their answer is lost, and edits are taken back at any moment.
describe('any order, with edits taken back', () => {
  it.each(Array.from({ length: 60 }, (_, i) => i + 1))('seed %i', async (seed) => {
    let x = seed * 7919;
    const rnd = (n: number) => { x = (x * 1103515245 + 12345) % 2147483648; return Math.floor((x / 2147483648) * n); };
    const a = await one({ status: 'want' }), b = await computer(), all = [a, b];
    await b.connect(ds);
    await go(b.open());
    const undo = new Map<Computer, Partial<Item>>();
    for (let step = 0; step < 30; step++) {
      const c = all[rnd(2)]!, it = (await c.item('1'))!, what = rnd(9);
      if (rnd(2)) refuse(rnd(2) ? {} : { status: 502, after: rnd(2) === 1 });
      const change: Partial<Item> | undefined = what === 0 ? { qty: step + 2 } : what === 1 ? { notes: 'n' + step } : what === 2 ? { status: (['want', 'in-cart', 'bought', 'dropped'] as const)[rnd(4)]! }
        : what === 3 ? (({ price, priceBy, priceHistory }) => ({ price, priceBy, priceHistory }))(mergeItem(it, toItem({ ...emptyExtracted(), price: 60 + 10 * rnd(4), currency: 'THB', qty: 1 }, { site: 's.test', capturedFrom: 'item', adapterVersion: null, addedBy: c === a ? 'Som' : 'Dad' }), 'replace'))
        : what < 6 ? undo.get(c) : undefined;
      if (change) {
        undo.set(c, Object.fromEntries(Object.keys(change).map((k) => [k, it[k as keyof Item]])));
        const send = await c.edit('1', change);
        if (rnd(3)) await go(send());
      } else if (what === 6) hand([{ Qty: cell.number(step + 50) }, { Notes: cell.text('hand ' + step) }, { Status: cell.select('bought') }, { Price: cell.number(60 + 10 * rnd(4)) }][rnd(4)]!);
      else await go(c.open());
      if (rnd(3) === 0) minutes(rnd(4));
    }
    notion.failures = [];
    for (let i = 0; i < 2; i++) { minutes(6); for (const c of all) await go(c.open()); }
    notion.calls.length = 0;
    minutes(6);
    for (const c of all) { await go(c.open()); expect(await c.waiting()).toEqual([]); }
    expect(writes()).toEqual([]);
    const late = await computer();
    await late.connect(ds);
    await go(late.open());
    const want = toProperties((await late.item('1'))!);
    for (const c of all) expect(toProperties((await c.item('1'))!)).toEqual(want);
    expect((await a.item('1'))!.qty).toBe(row().properties.Qty.number);
    expect((await a.item('1'))!.notes).toBe(plain(row().properties.Notes));
  });
});
