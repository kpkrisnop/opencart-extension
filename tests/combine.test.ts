import { beforeEach, describe, expect, it, vi } from 'vitest';
import { combineLines, equalLines, splitLine, whyNot } from '../src/lib/combine';
import { ItemSchema, type Item } from '../src/lib/schema';
import { alike, PROPERTIES } from '../src/sinks/rows';
import { cell, NotionSim, plain } from './notion-sim';
import { computer, full, go, stopAt, turns, type Computer } from './sync-client';

// Combine and its Undo. What can go wrong, and where it is tested:
//  - different products, or a status, project, currency or quantity that nobody may pick ("which lines")
//  - something of a line is lost in the sum, or is not put back ("the line that is left", "taken apart")
//  - Notion and a second computer do not end with the same lines ("two computers")
//  - someone edits or deletes a line in Notion before, during or after it ("someone else")
//  - the line that is left is edited, deleted, moved or combined again before Undo ("before Undo")
//  - Undo comes between any two requests of the sync after it ("during a pass")
//  - the worker stops at any step of it ("stopped at any step")
//  - the list is disconnected, or with another database, during any of this ("other databases", "by chance")
//  - what the page gets and says ("on the page")
const T = (d: number) => `2026-01-0${d}T00:00:00.000Z`;
/** Lines of one product: a is the oldest, c the one whose price was seen last. */
const same = (id: string, o: Partial<Item> = {}) => full(id, { productId: '777', productKey: 's.test:777:red', name: 'Desk', ...o });
const point = (price: number, d: number, by?: string) => ({ price, currency: 'THB', at: T(d), ...(by && { by }) });
const A = same('a', { qty: 1, price: 100, priceBy: 'Nid', createdAt: T(1), capturedAt: T(1), priceHistory: [point(100, 1, 'Nid')], notes: 'for Dad', tags: ['Desk'], project: null, sku: null, orders: [{ id: 'o1', qty: 1 }] });
const B = same('b', { qty: 2, price: 120, priceBy: 'Som', createdAt: T(2), capturedAt: T(2), priceHistory: [point(120, 2, 'Som')], notes: 'the red one', tags: ['desk', 'office'], project: 'P', sku: 'SKU-B', orders: [{ id: 'o1', qty: 2 }, { id: 'o2', qty: 1 }] });
const C = same('c', { qty: 3, price: 90, priceBy: undefined, createdAt: T(3), capturedAt: T(3), priceHistory: [], notes: 'for Dad', tags: ['new'], project: 'p', sku: 'SKU-C', orders: undefined });

describe('which lines', () => {
  it('two or more of the same product and choice', () => {
    expect([equalLines([]), equalLines([A]), equalLines([A, B]), equalLines([A, B, C]), equalLines([A, full('x')])]).toEqual([false, false, true, true, false]);
  });
  it('without the id of the shop the name, the choice and the store must be the same too', () => {
    const u = (o: Partial<Item> = {}) => ({ ...A, productId: 'unknown', productKey: 's.test:unknown', seller: 'Shop', ...o });
    expect([u(), u({ name: 'Chair' }), u({ seller: 'Other' }), u({ seller: null }), u({ variants: [] })].map((x) => equalLines([u(), x]))).toEqual([true, false, false, false, false]);
  });
  it('says what differs, and picks nothing', () => {
    expect([whyNot([A, B, C]), whyNot([A, full('x')])]).toEqual([undefined, 'Only items of the same product and the same choice can be combined.']);
    expect(whyNot([A, { ...B, status: 'bought' }])).toBe('The status differs: In cart and Bought. Give them the same status first.');
    expect(whyNot([B, { ...C, project: 'Office' }, { ...A, status: 'want' }])).toBe('The status differs: In cart and Want. Give them the same status first. The project differs: P and Office. Give them the same project first.');
    expect(whyNot([A, { ...B, currency: 'USD' }])).toContain('The currency of the price differs: THB and USD.');
    expect(whyNot([A, { ...B, currency: 'USD', price: null }])).toBeUndefined();
    expect(whyNot([A, { ...B, qty: 0 }])).toBe('A quantity is missing. Fill it in first.');
  });
});

describe('the line that is left', () => {
  it('is the oldest, with everything of the others', () => {
    const one = combineLines([C, B, A], T(9));
    expect(one).toEqual({ ...A, qty: 6, price: 90, priceBy: undefined, capturedAt: T(3), notes: 'for Dad\nthe red one', tags: ['Desk', 'office', 'new'], project: 'P', sku: 'SKU-B', updatedAt: T(9),
      priceHistory: [point(100, 1, 'Nid'), point(120, 2, 'Som'), point(90, 3)], orders: [{ id: 'o1', qty: 3 }, { id: 'o2', qty: 1 }] });
    expect(ItemSchema.safeParse(one).success).toBe(true);
  });
  it('a line without a price does not count, and the same point stands once', () => {
    const one = combineLines([A, { ...B, price: null, currency: 'USD', priceHistory: [...A.priceHistory] }], T(9));
    expect([one.price, one.currency, one.capturedAt, one.priceHistory]).toEqual([100, 'THB', T(1), A.priceHistory]);
    expect(combineLines([{ ...A, price: null, priceHistory: [] }, { ...B, price: null, priceHistory: [] }], T(9)).price).toBeNull();
  });
  it('the last point of the history is the price: typed in Notion later, or two saved at the same moment', () => {
    const typed = { ...A, price: 80, priceBy: undefined, priceHistory: [...A.priceHistory, point(80, 5)] }, one = combineLines([typed, B], T(9));
    expect([one.price, one.priceHistory.at(-1)!.price]).toEqual([80, 80]);
    const two = combineLines([A, { ...B, capturedAt: T(1), priceHistory: [point(120, 1, 'Som')] }], T(9));
    expect([two.price, two.priceHistory.at(-1)!.price]).toEqual([120, 120]);
  });
  it('a point keeps its currency when the line gets another one', () => {
    const one = combineLines([{ ...A, price: null, currency: 'USD', priceHistory: [{ price: 3, at: T(1) }] }, B], T(9));
    expect([one.currency, one.priceHistory[0]]).toEqual(['THB', { price: 3, currency: 'USD', at: T(1) }]);
  });
});

describe('taken apart', () => {
  const after = combineLines([A, B, C], T(9));
  it('nothing changed: as before', () => { expect(splitLine(after, A, after)).toEqual({ item: { ...A, updatedAt: T(9) }, stayed: [] }); });
  it('what someone changed stays, and is named; of the quantity only what was added goes', () => {
    const { item, stayed } = splitLine({ ...after, qty: 8, status: 'bought', notes: 'mine' }, A, after);
    expect([item.qty, item.status, item.notes, item.tags, item.price, stayed]).toEqual([3, 'bought', 'mine', A.tags, 100, ['status', 'quantity', 'notes']]);
    expect(splitLine({ ...after, qty: 2 }, A, after).item.qty).toBe(1);
    // The quantity from before again: another computer has taken the others off already.
    const four = { ...A, qty: 4 }, sum = combineLines([four, B, C], T(9));
    expect(splitLine({ ...sum, qty: 4 }, four, sum)).toMatchObject({ item: { qty: 4 }, stayed: [] });
  });
  it('a price that someone typed keeps its currency, and the points of the others go', () => {
    const { item } = splitLine({ ...after, price: 70, priceHistory: [...after.priceHistory, point(70, 8)] }, { ...A, currency: 'USD', price: null, priceHistory: [] }, after);
    expect([item.price, item.currency, item.priceHistory.map((p) => p.price)]).toEqual([70, 'THB', [70]]);
  });
});

let notion: NotionSim, ds: string;
const fresh = () => {
  notion = new NotionSim();
  ds = notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id;
  vi.stubGlobal('fetch', notion.fetch);
};
beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 24, 3, 0, 10), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.stubGlobal('navigator', {});
  fresh();
  return () => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); };
});
const minutes = (n: number) => vi.setSystemTime(Date.now() + n * 60_000);
const idOf = (p: any) => plain(notion.show(p).properties['Item ID']);
const pages = (id: string) => [...notion.pages.values()].filter((p) => idOf(p) === id);
const rows = () => notion.rows(ds).map((p) => [idOf(p), notion.show(p).properties.Qty.number]).sort();
const brief = async (c: Computer) => (await c.items()).map((i) => [i.id, i.qty]);
const again = async (c: Computer) => { const now = Date.now(); vi.clearAllTimers(); vi.setSystemTime(now); await c.restart(); };
const combine = (c: Computer, ids = ['a', 'b', 'c'], key?: string) => go(c.m.runOrder({ from: c.m.MAIN, to: c.m.MAIN, ids, combine: true }, key));
const undo = (c: Computer, by: string, key?: string) => go(c.m.runOrder({ from: c.m.MAIN, to: c.m.MAIN, ids: [], undo: by, combine: true }, key));
const bare = (items: Item[]) => items.map(({ updatedAt: _, ...it }) => JSON.parse(JSON.stringify(it)));
const notes = (c: Computer) => [...c.stored].filter(([k]) => k.startsWith('moveOrder:')).map(([, v]) => (v as any).said);
async function one(...items: Item[]) {
  const c = await computer();
  await c.connect(ds);
  await go((await c.save(...(items.length ? items : [A, B, C])))());
  minutes(5);
  return c;
}
async function settled(c: Computer) {
  for (let i = 0; i < 3; i++) { minutes(6); await go(c.open()); }
  expect(await c.waiting()).toEqual([]);
  expect(rows()).toEqual(await brief(c));
}

it('without Notion: one line, and Undo gives everything back, only once', async () => {
  const c = await computer();
  await c.save(A, B, C);
  const r = await combine(c);
  expect([r.moved!.done, r.key, await brief(c)]).toEqual([['a'], undefined, [['a', 6]]]);
  const u = await undo(c, r.moved!.by);
  expect([u.moved!.done, u.moved!.left, u.moved!.stayed, u.key]).toEqual([['a', 'b', 'c'], [], undefined, undefined]);
  expect([bare(await c.items()), await c.m.db.deleted.count()]).toEqual([bare([A, B, C]), 0]);
  await c.edit('a', { qty: 7 });
  expect((await undo(c, r.moved!.by)).moved!.done).toEqual([]);
  expect((await c.item('a'))!.qty).toBe(7);
});

describe('two computers', () => {
  it.each([true, false])('combine, Undo, and all is as before, with the same rows (the other one synced in between: %s)', async (between) => {
    const c = await one(), d = await computer();
    await d.connect(ds);
    await go(d.open());
    const was = await d.items(), ids = ['a', 'b', 'c'].map((id) => pages(id)[0]!.id), cells = JSON.stringify(notion.rows(ds).map((p) => p.cells));
    const r = await combine(c);
    await settled(c);
    if (between) await go(d.open());
    expect([rows(), await brief(d)]).toEqual([[['a', 6]], between ? [['a', 6]] : [['a', 1], ['b', 2], ['c', 3]]]);
    const u = await undo(c, r.moved!.by);
    expect(u.moved!.done).toEqual(['a', 'b', 'c']);
    await settled(c);
    await go(d.open());
    expect(bare(await c.items())).toEqual(bare([A, B, C]));
    // Notion does not hold the history and the orders, so only the other columns can be the same there.
    const now = await d.items();
    expect(now.length === 3 && now.every((it, i) => alike(it, was[i]!))).toBe(true);
    expect(JSON.stringify(notion.rows(ds).map((p) => p.cells))).toBe(cells);
    expect(['a', 'b', 'c'].map((id) => pages(id).map((p) => p.id))).toEqual(ids.map((id) => [id]));
  });
  it('both combine the same lines at the same time: nothing is added twice', async () => {
    const c = await one(), d = await computer();
    await d.connect(ds);
    await go(d.open());
    notion.offline = true;
    await combine(c); await combine(d);
    notion.offline = false;
    await settled(c); await go(d.open()); await settled(c);
    expect([await brief(c), await brief(d)]).toEqual([[['a', 6]], [['a', 6]]]);
  });
  it.each([[0, 1], [1, 0]])('both combined the same lines, and then both undo (first %i, then %i): no quantity is lost', async (first, second) => {
    const parts = [['a', 4], ['b', 2], ['c', 3]], c = await one({ ...A, qty: 4 }, B, C), d = await computer(), both = [c, d];
    await d.connect(ds);
    await go(d.open());
    const calm = async () => { for (const x of [c, d, c, d]) { minutes(6); await go(x.open()); } };
    notion.offline = true;
    const by = [await combine(c), await combine(d)].map((r) => r.moved!.by);
    notion.offline = false;
    await calm();
    for (const who of [first, second]) {
      await undo(both[who]!, by[who]!);
      await calm();
      expect([await brief(c), await brief(d), rows()], 'undone by ' + who).toEqual([parts, parts, parts]);
    }
  });
  it.each(['combined the line that is left into an older one', 'moved it to a list of its own'])('the other one %s: Undo does nothing, or a quantity would be there twice', async (what) => {
    const c = await one(same('0', { createdAt: '2025-01-01T00:00:00.000Z', qty: 5 }), A, B, C), d = await computer();
    await d.connect(ds);
    const r = await combine(c);
    await settled(c); await go(d.open());
    if (what.startsWith('moved')) await go(d.m.runOrder({ from: d.m.MAIN, to: (await d.m.addList('B')).id, ids: ['a'] }));
    else await combine(d, ['0', 'a']);
    minutes(6); await go(d.open());
    const u = await undo(c, r.moved!.by);
    expect([u.moved!.done, u.moved!.no]).toEqual([[], '"Desk" was deleted, moved or combined elsewhere meanwhile.']);
    await settled(c);
    expect(await brief(c)).toEqual([['0', what.startsWith('moved') ? 5 : 11]]);
  });
});

describe('someone else', () => {
  it.each([['marked one as bought', { Status: cell.select('bought') }, 'The status differs: In cart and Bought.'], ['deleted one', null, 'Some of these items are no longer on this list.']])('%s in Notion a moment ago: nothing is combined, and that is said', async (_, change, why) => {
    const c = await one(), page = pages('b')[0]!;
    if (change) notion.edit(page.id, change); else notion.trash(page.id);
    const r = await combine(c);
    expect([r.moved!.done, r.moved!.no]).toEqual([[], expect.stringContaining(why)]);
    await vi.advanceTimersByTimeAsync(2000); await turns();
    expect(notes(c)).toEqual([{ title: '3 items were not combined', text: expect.stringContaining(why), list: c.m.MAIN }]);
    await settled(c);
    expect(rows()).toEqual(change ? [['a', 1], ['b', 2], ['c', 3]] : [['a', 1], ['c', 3]]);
  });
  it('is editing one of them: nothing happens', async () => {
    const c = await one();
    c.outside.page = async (m: any) => (m.type === 'unsaved' && m.ids.includes('b') ? 'Desk' : undefined);
    expect((await combine(c)).moved).toMatchObject({ done: [], open: 'Desk' });
    expect(await brief(c)).toEqual([['a', 1], ['b', 2], ['c', 3]]);
  });
  it('had deleted the oldest one, and this computer was offline: the others are not lost with it', async () => {
    const c = await one();
    notion.trash(pages('a')[0]!.id);
    notion.offline = true;
    const r = await combine(c);
    notion.offline = false;
    expect(r.moved!.done).toEqual(['a']);
    await settled(c);
    expect([await brief(c), pages('a').length]).toEqual([[['a', 6]], 2]);
  });
  it.each([false, true])('had deleted the oldest one, and the sum reaches Notion only hours later, after another delete (disconnected: %s): it is not lost', async (disconnected) => {
    const c = await one(A, B, C, full('x'));
    if (disconnected) await c.m.clearConfig(); else notion.offline = true;
    await combine(c);
    minutes(120);
    await c.del('x');
    notion.trash(pages('a')[0]!.id);
    if (disconnected) await c.connect(ds); else notion.offline = false;
    await settled(c);
    expect((await brief(c))[0]).toEqual(['a', 6]);
  });
  it('deletes the line that is left, after it is in Notion: nobody can tell that from a move, so Undo does nothing and says so', async () => {
    const c = await one(), r = await combine(c);
    await settled(c);
    notion.trash(pages('a')[0]!.id);
    const u = await undo(c, r.moved!.by);
    expect([u.moved!.done, u.moved!.left]).toEqual([[], []]);
    await vi.advanceTimersByTimeAsync(2000); await turns();
    expect(notes(c)).toEqual([{ title: 'Combine was not undone', text: '"Desk" was deleted, moved or combined elsewhere meanwhile.', list: c.m.MAIN }]);
    await settled(c);
    expect(rows()).toEqual([]);
  });
  it('changed the line that is left in Notion: that stays, and only what was added goes', async () => {
    const c = await one(), r = await combine(c);
    await settled(c);
    notion.edit(pages('a')[0]!.id, { Qty: cell.number(8), Notes: cell.text('from Mum') });
    const u = await undo(c, r.moved!.by);
    expect(u.moved!.stayed).toEqual({ name: 'Desk', what: ['quantity', 'notes'] });
    await settled(c);
    expect([rows(), (await c.item('a'))!.notes, (await c.item('a'))!.price]).toEqual([[['a', 3], ['b', 2], ['c', 3]], 'from Mum', 100]);
  });
});

describe('before Undo', () => {
  it.each([false, true])('the list is disconnected, and connected again after it (combined in Notion: %s)', async (sent) => {
    const c = await one(), r = await combine(c);
    if (sent) await settled(c);
    await c.m.clearConfig();
    expect((await undo(c, r.moved!.by)).moved!.done).toEqual(['a', 'b', 'c']);
    await c.connect(ds);
    await settled(c);
    expect([bare(await c.items()), notion.pages.size]).toEqual([bare([A, B, C]), 3]);
  });
  it('the line that is left is being edited: nothing is undone, and it can be tried again', async () => {
    const c = await one(), r = await combine(c);
    c.outside.page = async (m: any) => (m.type === 'unsaved' && m.ids.includes('a') ? 'Desk' : undefined);
    expect((await undo(c, r.moved!.by)).moved).toMatchObject({ done: [], open: 'Desk' });
    c.outside.page = async () => undefined;
    expect((await undo(c, r.moved!.by)).moved!.done).toEqual(['a', 'b', 'c']);
    expect(bare(await c.items())).toEqual(bare([A, B, C]));
  });
  it('the line that is left is deleted here: the others come back, and Undo of that delete does not bring the sum back', async () => {
    const c = await one(), r = await combine(c), by = await c.del('a');
    const u = await undo(c, r.moved!.by);
    expect([u.moved!.done, u.moved!.left.map((i) => i.id), await brief(c)]).toEqual([['b', 'c'], ['a'], [['b', 2], ['c', 3]]]);
    await go(c.m.runOrder({ from: c.m.MAIN, to: c.m.MAIN, ids: [], undo: by }));
    await settled(c);
    expect(bare(await c.items())).toEqual(bare([A, B, C]));
  });
  it('it was moved to another list, or combined into an older line: nothing is undone, or a quantity would be there twice', async () => {
    const c = await one(), b = (await c.m.addList('B')).id, r = await combine(c), m = await go(c.m.runOrder({ from: c.m.MAIN, to: b, ids: ['a'] }));
    expect((await undo(c, r.moved!.by)).moved).toMatchObject({ done: [], no: '"Desk" was deleted, moved or combined elsewhere meanwhile.' });
    await go(c.m.runOrder({ from: c.m.MAIN, to: b, ids: [], undo: m.moved!.by }));
    await c.save(same('0', { createdAt: '2025-01-01T00:00:00.000Z', qty: 5 }));
    const more = await combine(c, ['0', 'a']);
    expect(await brief(c)).toEqual([['0', 11]]);
    expect((await undo(c, r.moved!.by)).moved!.no).toBeTruthy();
    await undo(c, more.moved!.by); await undo(c, r.moved!.by);
    await settled(c);
    expect(await brief(c)).toEqual([['0', 5], ['a', 1], ['b', 2], ['c', 3]]);
  });
  it('a third line was added to it by a second step: the two can be undone in any order', async () => {
    for (const first of [0, 1]) {
      fresh();
      const c = await one(), r = [await combine(c, ['a', 'b']), await combine(c, ['a', 'c'])];
      expect(await brief(c)).toEqual([['a', 6]]);
      await undo(c, r[first]!.moved!.by); await undo(c, r[1 - first]!.moved!.by);
      await settled(c);
      expect(await brief(c)).toEqual([['a', 1], ['b', 2], ['c', 3]]);
      expect((await c.item('a'))!.priceHistory).toEqual(A.priceHistory);
    }
  });
});

describe('the status was changed before Undo: all that come back have it, or someone would buy them twice', () => {
  const status = async (c: Computer) => (await c.items()).map((i) => [i.id, i.qty, i.status]);
  const inNotion = () => notion.rows(ds).map((p) => [idOf(p), notion.show(p).properties.Status.select?.name.toLowerCase()]).sort();
  const BOUGHT = [['a', 1, 'bought'], ['b', 2, 'bought'], ['c', 3, 'bought']];
  it('without Notion, and Undo a second time changes nothing', async () => {
    const c = await computer();
    await c.save(A, B, C);
    const r = await combine(c);
    await c.edit('a', { status: 'bought' });
    const u = await undo(c, r.moved!.by);
    expect([await status(c), u.moved!.stayed]).toEqual([BOUGHT, { name: 'Desk', what: [], status: 'bought' }]);
    await c.edit('b', { status: 'want' });
    await undo(c, r.moved!.by);
    expect((await c.item('b'))!.status).toBe('want');
  });
  it.each([[true, true], [true, false], [false, true], [false, false]])('two computers (combined in Notion before: %s, marked on the other one: %s)', async (sent, there) => {
    const c = await one(), d = await computer();
    await d.connect(ds);
    await go(d.open());
    const ids = notion.rows(ds).map((p) => p.id).sort(), r = await combine(c);
    if (sent || there) await settled(c);
    if (there) { await go(d.open()); await d.edit('a', { status: 'bought' }); await go(d.open()); } else await c.edit('a', { status: 'bought' });
    const u = await undo(c, r.moved!.by);
    expect(u.moved!.stayed).toEqual({ name: 'Desk', what: [], status: 'bought' });
    await settled(c); await go(d.open()); await settled(c);
    expect([await status(c), await status(d)]).toEqual([BOUGHT, BOUGHT]);
    expect(inNotion()).toEqual([['a', 'bought'], ['b', 'bought'], ['c', 'bought']]);
    expect(notion.rows(ds).map((p) => p.id).sort()).toEqual(ids); // the same rows, no new ones
  });
  it('marked and then deleted here: the others have it, and so has the line when its delete is undone', async () => {
    const c = await one(), r = await combine(c);
    await c.edit('a', { status: 'bought' });
    const by = await c.del('a'), u = await undo(c, r.moved!.by);
    expect([await status(c), u.moved!.stayed]).toEqual([BOUGHT.slice(1), { name: 'Desk', what: [], status: 'bought' }]);
    await go(c.m.runOrder({ from: c.m.MAIN, to: c.m.MAIN, ids: [], undo: by }));
    await settled(c);
    expect(await status(c)).toEqual(BOUGHT);
  });
  it('the window was closed: the note says it', async () => {
    const c = await one(), r = await combine(c);
    await c.edit('a', { status: 'dropped' });
    await undo(c, r.moved!.by);
    await vi.advanceTimersByTimeAsync(2000); await turns();
    expect(notes(c)).toEqual([{ title: 'Combine was undone, but not completely', text: '"Desk" was marked as Dropped meanwhile, so every item that came back is Dropped now.', list: c.m.MAIN }]);
  });
});

describe('known limits (decision 245)', () => {
  it('two computers change the same lines before either has synced: one quantity wins, and the other is lost', async () => {
    const c = await one(), d = await computer();
    await d.connect(ds);
    await go(d.open());
    notion.offline = true;
    await combine(c, ['a', 'b']); await combine(d, ['a', 'c']);
    notion.offline = false;
    for (const x of [c, d, c, d]) { minutes(6); await go(x.open()); }
    expect(await brief(d)).toEqual(await brief(c));
    expect((await c.items()).reduce((n, i) => n + i.qty, 0)).toBeLessThan(6);
  });
  it('Notion does not answer: what someone marked there in that time is not seen by Combine or by Undo', async () => {
    const c = await one();
    notion.edit(pages('b')[0]!.id, { Status: cell.select('bought') });
    notion.offline = true;
    const r = await combine(c);
    notion.offline = false;
    await settled(c);
    expect((await c.items()).map((i) => [i.id, i.status])).toEqual([['a', 'in-cart']]);
    notion.edit(pages('a')[0]!.id, { Status: cell.select('bought') });
    notion.offline = true;
    await undo(c, r.moved!.by);
    notion.offline = false;
    await settled(c);
    expect((await c.items()).map((i) => i.status)).toEqual(['bought', 'bought', 'in-cart']); // b as it was marked in Notion, c as it was
  });
  it('after Undo the price history of another computer has the last price and the one from before as points of its own', async () => {
    const c = await one(), d = await computer(), past = async () => (await d.item('a'))!.priceHistory.map((p) => p.price);
    await d.connect(ds);
    await go(d.open());
    const r = await combine(c);
    await settled(c); await go(d.open());
    await undo(c, r.moved!.by);
    await settled(c); await go(d.open());
    expect([await past(), (await c.item('a'))!.priceHistory.map((p) => p.price)]).toEqual([[100, 90, 100], [100]]);
  });
});

describe('other databases', () => {
  const at = (source: string) => notion.rows(source).map((p) => [idOf(p), notion.show(p).properties.Qty.number]).sort();
  const whole = [['a', 6]], parts = [['a', 1], ['b', 2], ['c', 3]];
  it.each([[false, false], [false, true], [true, false], [true, true]])('combined while away from its database (with another one: %s), and Undo (back there before: %s)', async (other, before) => {
    const c = await one(), more = notion.addSource({ Name: { title: {} }, ...PROPERTIES }, 'Y').id;
    await c.m.clearConfig();
    if (other) { await c.connect(more); for (let i = 0; i < 3; i++) { minutes(6); await go(c.open()); } }
    const r = await combine(c);
    const back = async () => { await c.m.clearConfig(); await c.connect(ds); await settled(c); };
    if (before) { await back(); expect([await brief(c), at(ds)]).toEqual([whole, whole]); }
    await undo(c, r.moved!.by);
    expect((await c.m.db.deleted.toArray()).filter((d) => d.away && !d.sent)).toEqual([]);
    await back();
    expect([await brief(c), at(ds), pages('b').filter((p) => p.ds === ds).length]).toEqual([parts, parts, 1]);
    if (other) { await c.m.clearConfig(); await c.connect(more); for (let i = 0; i < 3; i++) { minutes(6); await go(c.open()); } expect([await brief(c), at(more)]).toEqual([parts, parts]); }
  });
  it('someone changed one of the others there meanwhile: that line comes back as they left it', async () => {
    const c = await one();
    await c.m.clearConfig();
    await combine(c);
    minutes(30);
    notion.edit(pages('b')[0]!.id, { Status: cell.select('bought') });
    await c.connect(ds);
    await settled(c);
    expect((await c.items()).map((i) => [i.id, i.qty, i.status])).toEqual([['a', 6, 'in-cart'], ['b', 2, 'bought']]);
  });
});

it('by chance: combine, Undo, sync, disconnect, another database and back, a stopped worker: the quantities always add up', async () => {
  for (let seed = 1; seed <= 40; seed++) {
    fresh();
    let x = seed * 7919;
    const chance = () => (x = (x * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff, some = <V>(all: V[]) => all[Math.floor(chance() * all.length)]!;
    const c = await one(A, B, C, same('d', { qty: 4, createdAt: T(4), orders: undefined })), both = [ds, notion.addSource({ Name: { title: {} }, ...PROPERTIES }, 'Y').id], done: string[] = [], log: string[] = ['seed ' + seed];
    const total = async () => (await c.items()).reduce((n, i) => n + i.qty, 0);
    let on: string | undefined = ds;
    for (let step = 0; step < 12; step++) {
      const what = some(['combine', 'combine', 'undo', 'undo', 'sync', 'leave', 'connect', 'restart']);
      log.push(what);
      if (what === 'combine') {
        const ids = (await c.items()).map((i) => i.id).filter(() => chance() < 0.7), r = ids.length > 1 && (await combine(c, ids)).moved!;
        if (r && r.done.length) done.push(r.by);
        log.push(String(ids));
      } else if (what === 'undo' && done.length) { const n = Math.floor(chance() * done.length); log.push('#' + n); await undo(c, done[n]!); }
      else if (what === 'sync') { minutes(3); await go(c.open()); }
      else if (what === 'leave' || what === 'connect') {
        await c.m.clearConfig();
        on = what === 'leave' ? undefined : some(both);
        log.push(String(on));
        if (on) await c.connect(on);
      } else if (what === 'restart') await again(c);
      expect(await total(), log.join(' ')).toBe(10);
    }
    // At the end with each of the two once more: what was done elsewhere reaches it too.
    for (const source of [...both, ds]) {
      if (on !== source) { await c.m.clearConfig(); await c.connect(source); on = source; }
      for (let i = 0; i < 3; i++) { minutes(6); await go(c.open()); }
      expect([await total(), notion.rows(source).map((p) => [idOf(p), notion.show(p).properties.Qty.number]).sort()], log.join(' ')).toEqual([10, await brief(c)]);
    }
    c.m.closeAll();
  }
}, 120_000);

it('during a pass: Undo between any two requests of the sync after it', async () => {
  let during = true, n = 1;
  for (; during; n++) {
    fresh();
    const c = await one();
    await c.m.combineItems(c.m.MAIN, ['a', 'b', 'c'], { by: 'x' });
    let calls = 0, back: Promise<unknown> | undefined;
    notion.before = async () => { if (++calls === n) await (back = c.m.undoDelete(c.m.MAIN, 'x')); };
    await go(c.open());
    during = !!back;
    notion.before = undefined;
    if (during) {
      await settled(c);
      expect([bare(await c.items()), notion.pages.size], 'request ' + n).toEqual([bare([A, B, C]), 3]);
    }
    c.m.closeAll();
  }
  expect(n).toBeGreaterThan(8);
});

describe('on the page', () => {
  /** The page and the worker share the storage and the database. lost: the worker does it, but its answer never comes. */
  async function page(c: Computer, answer: (m: any) => Promise<unknown> = (m) => c.m.runOrder(m.order, m.key)) {
    vi.resetModules();
    vi.doMock('wxt/browser', () => ({ browser: { storage: { local: c.local }, runtime: { sendMessage: answer }, action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} } } }));
    const ui = await import('../src/ui/move');
    vi.doUnmock('wxt/browser');
    return { ui, list: (await c.m.getList(c.m.MAIN))! };
  }
  it('says what was done, and Undo what is back', async () => {
    const c = await one(), { ui, list } = await page(c), r = await go(ui.combine(list, ['a', 'b', 'c']));
    expect([ui.combinedText(r, 3), r.by !== '']).toEqual(['Combined 3 items into one.', true]);
    expect(await go(ui.takeBack(list, list, r.by, false, true))).toEqual({ text: 'Undone. 3 separate items are on the list again.', ids: ['a', 'b', 'c'], stay: false });
    expect((await go(ui.takeBack(list, list, r.by, false, true))).text).toBe('There is nothing left to undo.');
  });
  it('says why nothing was done, and what stayed after Undo', async () => {
    const c = await one(A, { ...B, status: 'bought' }, C), { ui, list } = await page(c);
    expect(ui.combinedText(await go(ui.combine(list, ['a', 'b'])), 2)).toBe('The status differs: In cart and Bought. Give them the same status first. Nothing was combined.');
    const r = await go(ui.combine(list, ['a', 'c']));
    await c.edit('a', { status: 'bought', qty: 5 });
    expect(await go(ui.takeBack(list, list, r.by, false, true))).toEqual({ ids: ['a', 'c'], stay: true, text: 'Undone. 2 separate items are on the list again. "Desk" was marked as Bought meanwhile, so every item that came back is Bought now. "Desk" was changed meanwhile, and that stays. Not as before: quantity.' });
  });
  it('the answer got lost, but it was done: Undo is still there', async () => {
    const c = await one(), { ui, list } = await page(c, async (m) => { await c.m.runOrder(m.order, m.key); throw new Error('closed'); });
    const r = await go(ui.combine(list, ['a', 'b', 'c']));
    expect([r.done, r.late, await brief(c)]).toEqual([['a'], undefined, [['a', 6]]]);
    await undo(c, r.by);
    expect(await brief(c)).toEqual([['a', 1], ['b', 2], ['c', 3]]);
  });
});

it.each(['combine', 'undo'])('stopped at any step of %s: the next start finishes it, and nothing is added or taken off twice', async (what) => {
  for (let n = 1, ended = false; !ended; n++) {
    fresh();
    const c = await one(), by = what === 'undo' ? (await combine(c)).moved!.by : '';
    if (by && n % 2) await go(c.open());
    const back = stopAt(c, n, c.m.MAIN);
    void c.m.runOrder({ from: c.m.MAIN, to: c.m.MAIN, combine: true, ...(by ? { ids: [], undo: by } : { ids: ['a', 'b', 'c'] }) }, 'moveOrder:x').then(() => { ended = true; });
    // Two looks at Notion, at most 5 seconds each, one answer at a time.
    for (let i = 0; i < 150 && !ended; i++) { await turns(2); await vi.advanceTimersByTimeAsync(100); }
    back(); await again(c);
    const began = c.stored.has('moveOrder:x'), now = await brief(c), whole = [['a', 6]], parts = [['a', 1], ['b', 2], ['c', 3]];
    expect([whole, parts], 'stopped at ' + n).toContainEqual(now); // never something in between
    await go(c.m.resumeOrders());
    if (!began && !ended) await (by ? undo(c, by) : combine(c)); // the click never arrived
    await settled(c);
    expect([await brief(c), c.stored.has('moveOrder:x')], 'stopped at ' + n).toEqual([by ? parts : whole, false]);
    if (by) expect(bare(await c.items()), 'stopped at ' + n).toEqual(bare([A, B, C]));
    c.m.closeAll();
    expect(n).toBeLessThan(500);
  }
}, 60_000);
