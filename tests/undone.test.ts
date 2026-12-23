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
  ['status', { status: 'dropped' }, { status: 'want' }, { Status: cell.select('want') }],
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

describe('"bought" wins', () => {
  const status = () => row().properties.Status.select.name;
  const OPEN = ['want', 'in-cart', 'dropped'] as const;
  const PAIRS = OPEN.flatMap((from) => OPEN.filter((to) => to !== from).map((to) => [from, to] as const));
  /** Both sides say this, nothing waits, and nothing more is written. */
  async function rests(b: Computer, s: string) {
    await go(b.open());
    notion.calls.length = 0;
    for (let i = 0; i < 3; i++) { minutes(5); await go(b.open()); }
    expect([(await b.item('1'))!.status, status(), await b.waiting(), writes()]).toEqual([s, s, [], []]);
  }
  it.each(PAIRS)('over an unsent change from %s to %s, and the change can be made again on purpose', async (from, to) => {
    const b = await one({ status: from });
    await b.edit('1', { status: to, notes: 'mine' });
    await b.restart();
    hand({ Status: cell.select('bought') });
    await rests(b, 'bought');
    expect(plain(row().properties.Notes)).toBe('mine');
    refuse(); // on purpose now, also when it is sent only later
    await go((await b.edit('1', { status: to }))());
    expect(status()).toBe('bought');
    await b.restart();
    await rests(b, to);
  });
  it.each(PAIRS)('sent from here, over a change from %s to %s made elsewhere meanwhile', async (from, to) => {
    const b = await one({ status: from });
    await b.edit('1', { status: 'bought' });
    hand({ Status: cell.select(to) });
    await rests(b, 'bought');
  });
  it('over a change that was tried before the "bought", and refused', async () => {
    const b = await one({ status: 'want' });
    refuse();
    await go((await b.edit('1', { status: 'dropped' }))());
    hand({ Status: cell.select('bought') });
    await rests(b, 'bought');
  });
  describe('also when the option in Notion is named "Bought"', () => {
    beforeEach(() => {
      ds = notion.addSource({ Name: { title: {} }, ...PROPERTIES, Status: { select: { options: ['Want', 'In cart', 'Bought', 'Dropped'].map((name) => ({ name })) } } }).id;
    });
    /** Both sides, and nothing more to send. */
    const isBought = async (b: Computer) => { minutes(5); await go(b.open()); expect([(await b.item('1'))!.status, status(), await b.waiting()]).toEqual(['bought', 'Bought', []]); };
    it.each(['want', 'dropped', 'in-cart'] as const)('over an unsent "%s"; on purpose it can be changed', async (to) => {
      const b = await one({ status: to === 'want' ? 'dropped' : 'want' });
      await b.edit('1', { status: to });
      hand({ Status: cell.select('Bought') });
      await isBought(b);
      await go((await b.edit('1', { status: to }))());
      expect(status().toLowerCase()).toBe(to);
      expect((await b.item('1'))!.status).toBe(to);
    });
    it('first contact with a newer waiting "want"', async () => {
      const b = await computer({ pendingSync: ['1'] });
      await b.connect(ds);
      notion.addRow(ds, { Name: cell.title('Item 1'), 'Item ID': cell.text('1'), Status: cell.select('Bought') });
      await b.m.db.items.put(line('1', { status: 'want', updatedAt: new Date(Date.now() + 5 * 60_000).toISOString() }));
      await go(b.open());
      await isBought(b);
    });
  });
  it('a file with an older state does not undo it, and changing it by hand afterwards works', async () => {
    const b = await one({ status: 'bought' });
    const { changed } = await b.m.importItems(JSON.stringify([{ ...(await b.item('1'))!, status: 'want', notes: 'file', updatedAt: new Date(Date.now() + 1000).toISOString() }]));
    await go(b.m.requestSync({ ids: changed }));
    await rests(b, 'bought');
    expect(plain(row().properties.Notes)).toBe('file');
    await go((await b.edit('1', { status: 'want' }))());
    await rests(b, 'want');
  });
  // 1.5.0 kept such a change, and noted the "bought" as missed or, for a line that had to be sent, not at all.
  it.each([[['Status'], 'want'], [undefined, null]])('also when 1.5.0 had read it and the change still waits (missed: %s)', async (missed, mine) => {
    const b = await one({ status: 'want' });
    await b.edit('1', { status: 'dropped' });
    hand({ Status: cell.select('bought') });
    const r = (await b.m.db.rows.get([ds, '1']))!;
    await b.m.db.rows.put({ ...r, edited: row().last_edited_time, seen: { ...r.seen, Status: 'bought' }, mine: { ...r.mine, Status: mine }, missed });
    await rests(b, 'bought');
  });
  it('set right after our write and already in its answer', async () => {
    const b = await one({ status: 'want' });
    vi.stubGlobal('fetch', async (url: string, init: any) => {
      const answer = await notion.fetch(url, init);
      if (init.method !== 'PATCH' || status() === 'bought') return answer;
      hand({ Status: cell.select('bought') });
      return new Response(JSON.stringify(row()));
    });
    await go((await b.edit('1', { status: 'in-cart' }))());
    await rests(b, 'bought');
  });
  it('known limit: set between our read and our write it is overwritten, and everybody sees that alike', async () => {
    const b = await one({ status: 'want' }), a = await computer();
    await a.connect(ds);
    await go(a.open());
    notion.before = (m) => { if (m === 'PATCH') { notion.before = undefined; hand({ Status: cell.select('bought') }); } };
    await go((await b.edit('1', { status: 'in-cart' }))());
    await rests(b, 'in-cart');
    await rests(a, 'in-cart');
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
    /** Changed from "bought" on purpose, per computer: only this may overwrite a "bought" in Notion. */
    const purpose = new Map<Computer, string>();
    /** Someone bought it, and nobody changed that on purpose. */
    let bought = false, writer = a;
    const undone: unknown[] = [];
    notion.before = (m, path, body) => {
      const to = m === 'PATCH' && path.startsWith('/pages/') && (notion.failures[0]?.after ?? !notion.failures.length) && body.properties?.Status?.select.name;
      if (to && to !== 'bought' && row().properties.Status.select.name === 'bought' && purpose.get(writer) !== to) undone.push([writer === a ? 'a' : 'b', to]);
    };
    for (let step = 0; step < 30; step++) {
      const c = all[rnd(2)]!, it = (await c.item('1'))!, what = rnd(9);
      writer = c;
      if (rnd(2)) refuse(rnd(2) ? {} : { status: 502, after: rnd(2) === 1 });
      const change: Partial<Item> | undefined = what === 0 ? { qty: step + 2 } : what === 1 ? { notes: 'n' + step } : what === 2 ? { status: (['want', 'in-cart', 'bought', 'dropped'] as const)[rnd(4)]! }
        : what === 3 ? (({ price, priceBy, priceHistory }) => ({ price, priceBy, priceHistory }))(mergeItem(it, toItem({ ...emptyExtracted(), price: 60 + 10 * rnd(4), currency: 'THB', qty: 1 }, { site: 's.test', capturedFrom: 'item', adapterVersion: null, addedBy: c === a ? 'Som' : 'Dad' }), 'replace'))
        : what < 6 ? undo.get(c) : undefined;
      if (change) {
        undo.set(c, Object.fromEntries(Object.keys(change).map((k) => [k, it[k as keyof Item]])));
        // Back to a "bought" that was known here is an edit taken back: what someone changed on purpose meanwhile counts.
        if (change.status === 'bought') { purpose.delete(c); if ((await c.m.db.rows.get([ds, '1']))!.mine.Status !== 'bought') bought = !purpose.size; }
        else if (change.status && (it.status === 'bought' || purpose.get(c) === it.status)) { purpose.set(c, change.status); bought = false; }
        else if (change.status) purpose.delete(c);
        const send = await c.edit('1', change);
        if (rnd(3)) await go(send());
      } else if (what === 6) {
        const cells = [{ Qty: cell.number(step + 50) }, { Notes: cell.text('hand ' + step) }, { Status: cell.select('bought') }, { Price: cell.number(60 + 10 * rnd(4)) }][rnd(4)]!;
        hand(cells);
        if (cells.Status) bought = !purpose.size;
      } else await go(c.open());
      if (!(await c.waiting()).length) purpose.delete(c); // sent: a "bought" from now on is a new one
      if (rnd(3) === 0) minutes(rnd(4));
    }
    notion.failures = [];
    for (let i = 0; i < 2; i++) { minutes(6); for (const c of all) await go((writer = c).open()); }
    expect(undone).toEqual([]);
    if (bought) expect(row().properties.Status.select.name).toBe('bought');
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
