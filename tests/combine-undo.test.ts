import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListId } from '../src/lib/lists';
import { combine, sameInfo } from '../src/lib/merge';
import type { Item } from '../src/lib/schema';
import { PROPERTIES } from '../src/sinks/rows';
import { cell, NotionSim, plain } from './notion-sim';
import { computer, full, go, stopAt, turns, type Computer } from './sync-client';

// Combining equal lines on a move or copy, and Undo. What can go wrong, and where it is tested:
//  - the worker stops at any step of a move or an undo: a quantity is never lost, added twice or taken off twice ("stopped at any step")
//  - the item is edited on the source, on the target or on both before the move goes on ("then ...")
//  - two items go into one line, and one of them has to come out again ("two into one line")
//  - the line on the target is changed, deleted or moved on before Undo ("changed meanwhile")
//  - a sync runs at any moment of a move or an undo, also with a row that is being made or deleted ("while a pass runs")
//  - Undo after the rows of both sides reached Notion ("after the rows reached Notion")
//  - a move that 1.7.0 left unfinished ("cut off in 1.7.0")
//  - Notion refuses the delete, or the first sync after Undo fails ("a busy Notion")
//  - all of it in any order ("in any order")
const K1 = 'test_key_one', K2 = 'test_key_two';
let notion: NotionSim;
beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 23, 3, 0, 10), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.stubGlobal('navigator', {});
  notion = new NotionSim();
  vi.stubGlobal('fetch', notion.fetch);
  return () => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); };
});
const minutes = (n: number) => vi.setSystemTime(Date.now() + n * 60_000);
const source = () => notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id;
async function two(connected = false) {
  const c = await computer(), a = c.m.MAIN, b = (await c.m.addList('B')).id, A = c.on(a), B = c.on(b);
  await A.items(); await B.items();
  const [dsA, dsB] = [source(), source()];
  notion.keys.set(K1, new Set([dsA])).set(K2, new Set([dsB]));
  if (connected) { await A.connect(dsA, K1); await B.connect(dsB, K2); }
  return { c, a, b, A, B, dsA, dsB };
}
/** The same product as full('1'), as another person saved it earlier on the other list. */
const theirs = (o: Partial<Item> = {}) => full('t', { ...full('1'), id: 't', qty: 2, tags: ['T2', 't1'], notes: ' mine\n', addedBy: 'Dad', priceBy: 'Dad', createdAt: '2025-12-01T00:00:00.000Z', images: [], description: 'other', project: 'p',
  priceHistory: [{ price: 100, currency: 'THB', at: '2025-12-01T00:00:00.000Z', by: 'Dad' }, full('1').priceHistory[1]!], ...o });
const same = (it: Item) => ({ ...it, updatedAt: '' });
const rows = (ds: string) => notion.rows(ds).map((p) => { const x = notion.show(p).properties; return [plain(x['Item ID']), x.Qty.number]; }).sort();

describe('equal lines', () => {
  it('are those that look the same: product, shop, variants, prices, currency, status, project, tags, notes, name, store and SKU', () => {
    const a = full('1');
    expect(sameInfo(a, theirs())).toBe(true);
    const other: Partial<Item>[] = [{ productKey: 'x' }, { variants: [{ name: null, value: 'Blue' }] }, { variants: [] }, { price: 99 }, { price: null }, { currency: 'USD' }, { currency: null }, { status: 'want' }, { status: 'bought' }, { project: null }, { project: 'Q' }, { tags: ['t1'] }, { tags: [] }, { notes: '' }, { notes: 'mine too' }, { name: 'Lamp for the hall' }, { seller: 'Shop B' }, { sku: 'S2' }, { originalPrice: 500 }, { orders: [{ id: 'A', qty: 1 }] }];
    for (const o of other) expect(sameInfo(a, theirs(o)), JSON.stringify(o)).toBe(false);
    expect(sameInfo({ ...a, seller: 'Shop A', sku: null }, theirs({ seller: ' Shop A ', sku: '', name: a.name + ' ', url: 'https://x.test/1?from=mail' }))).toBe(true); // one product has several links
    expect(sameInfo({ ...a, productId: 'unknown' }, theirs({ productId: 'unknown' }))).toBe(false); // two products of the shop can both have no id
  });
  it('combined: the quantity, the prices without repeats, and the earliest date with its name', () => {
    const now = '2026-12-23T00:00:00.000Z', c = combine(theirs(), full('1'), true, now);
    expect(c).toEqual({ ...theirs(), qty: 6, updatedAt: now, priceHistory: [theirs().priceHistory[0], ...full('1').priceHistory] });
    expect(combine(full('1'), theirs(), true, now)).toMatchObject({ id: '1', qty: 6, createdAt: theirs().createdAt, addedBy: 'Dad', priceBy: 'Som' });
    expect(combine(theirs({ qty: 0.1 }), full('1', { qty: 0.2 }), true, now).qty).toBe(0.3);
    const again = combine(c, full('1'), false, 'later');
    expect(again).toBe(c); // a copy of what is there changes nothing at all
  });
});

describe('move and copy with a line that is there', () => {
  it('a move adds the quantity; what does not match, and an unknown quantity, comes as a line of its own', async () => {
    const { c, a, b, A, B } = await two();
    await A.save(full('1'), full('2'), full('3', { qty: 0 }), full('4')); await B.save(theirs(), full('z2', { ...full('2'), id: 'z2', notes: 'other' }), full('z3', { ...full('3'), id: 'z3', qty: 5 }));
    const r = await c.m.moveItems(a, b, ['1', '2', '3', '4']);
    expect([r.done.length, r.combined, await A.items()]).toEqual([4, 1, []]);
    expect((await B.items()).map((i) => [i.name, i.qty, i.notes.trim()]).sort()).toEqual([['Item 1', 6, 'mine'], ['Item 2', 4, 'mine'], ['Item 2', 4, 'other'], ['Item 3', 0, 'mine'], ['Item 3', 5, 'mine'], ['Item 4', 4, 'mine']]);
  });
  it('a copy leaves the quantity, also the third time', async () => {
    const { c, a, b, A, B } = await two();
    await A.save(full('1')); await B.save(theirs());
    for (let i = 0; i < 3; i++) expect((await c.m.moveItems(a, b, ['1'], { copy: true })).combined).toBe(1);
    expect((await B.items()).map((i) => [i.id, i.qty, i.priceHistory.length])).toEqual([['t', 2, 3]]);
    expect(await A.items()).toEqual([full('1')]);
  });
  it('lines that are double on one list stay two, but both go into a line of the other', async () => {
    const { c, a, b, A, B } = await two(), twin = full('1b', { ...full('1'), id: '1b', qty: 1 });
    await A.save(full('1'), twin);
    expect((await c.m.moveItems(a, b, ['1', '1b'])).combined).toBe(0);
    expect((await B.items()).map((i) => i.qty).sort()).toEqual([1, 4]);
    await c.m.moveItems(b, a, (await B.items()).map((i) => i.id));
    await B.save(theirs());
    const r = await c.m.moveItems(a, b, (await A.items()).map((i) => i.id));
    expect([r.combined, (await B.items()).map((i) => [i.id, i.qty])]).toEqual([2, [['t', 7]]]);
    // And back again, one after the other.
    const u = await c.m.undoMove(a, b, r.by);
    expect([u.done.length, u.combined, (await A.items()).map((i) => i.qty).sort(), (await B.items()).map(same)]).toEqual([2, 2, [1, 4], [same(theirs())]]);
  });
  it('the target is read from Notion first when something could be combined, also from the popup: "bought" there gets nothing added', async () => {
    const { c, a, b, A, B, dsB } = await two(true);
    await go((await B.save(theirs({ status: 'want' })))());
    notion.edit(notion.rows(dsB)[0]!.id, { Status: cell.select('bought') });
    await A.save(full('1', { status: 'want' }));
    minutes(1);
    const r = await go(c.m.runOrder({ from: a, to: b, ids: ['1'], fresh: true }));
    expect(r.moved!.combined).toBe(0);
    expect((await B.items()).map((i) => [i.status, i.qty]).sort()).toEqual([['bought', 2], ['want', 4]]);
  });
});

describe('stopped at any step of a move', () => {
  const then: [string, (x: Awaited<ReturnType<typeof two>>) => Promise<unknown>, (lines: string[][]) => void][] = [
    ['nothing', async () => {}, (l) => expect(l).toEqual([['Item 1', '6', 'mine'], ['Item 2', '4', 'mine']])],
    ['another quantity on the source', async ({ A }) => (await A.item('1')) && A.edit('1', { qty: 5 }), (l) => expect(['6', '7']).toContain(l[0]![1])],
    ['another note on the source', async ({ A }) => (await A.item('1')) && A.edit('1', { notes: 'later' }), (l) => { if (l.length === 3) expect(l).toEqual([['Item 1', '2', 'mine'], ['Item 1', '4', 'later'], ['Item 2', '4', 'mine']]); else expect(l[0]).toEqual(['Item 1', '6', 'mine']); }],
    ['another note on the target', async ({ B }) => B.edit('t', { notes: 'theirs' }), (l) => expect(l.filter(([n]) => n === 'Item 1').reduce((s, [, q]) => s + Number(q), 0)).toBe(6)],
  ];
  it.each(then)('then %s: the quantity is there once', async (_what, edit, check) => {
    const seen = new Set<string>();
    let ended = false;
    for (let n = 1; !ended; n++) {
      const x = await two(true), { c, a, b, A, B } = x;
      await A.save(full('1'), full('2')); await B.save(theirs());
      const back = stopAt(c, n, a, b);
      void c.m.runOrder({ from: a, to: b, ids: ['1', '2'], fresh: true }).then(() => { ended = true; });
      await turns(); await vi.advanceTimersByTimeAsync(6000); await turns();
      back();
      await c.restart();
      seen.add((await A.items()).length + '' + (await B.item('t'))!.qty);
      minutes(1);
      await edit(x);
      await go(c.m.resumeOrders());
      expect((await A.items()).length, 'stopped at ' + n).toBe(0);
      check((await B.items()).map((i) => [i.name, String(i.qty), i.notes.trim()]).sort((p, q) => p.join().localeCompare(q.join())));
      expect(await c.m.underway(a, b, ['1', '2'])).toBe(false);
      c.m.closeAll();
      expect(n).toBeLessThan(80);
    }
    expect([...seen].sort()).toEqual(['06', '22', '26']); // after, before and between the two writes
  });
  /** The target is written, the source is not. */
  async function between(o: { c: Computer; a: ListId; b: ListId }, ids: string[]) {
    const db = o.c.db(o.a) as any, run = db.transaction.bind(db);
    db.transaction = (mode: string, ...x: any[]) => (mode === 'rw' ? new Promise(() => {}) : run(mode, ...x));
    void o.c.m.moveItems(o.a, o.b, ids, { by: 'm' });
    await turns();
    await o.c.restart();
  }
  it('two into one line, one of them edited: only that one comes out again', async () => {
    const x = await two(), { c, a, b, A, B } = x;
    await A.save(full('1'), full('1b', { ...full('1'), id: '1b', qty: 1 })); await B.save(theirs());
    await between(x, ['1', '1b']);
    expect((await B.item('t'))!.qty).toBe(7);
    await A.edit('1', { notes: 'later' });
    const r = await c.m.moveItems(a, b, ['1', '1b'], { by: 'm' });
    expect([r.left, r.done.length, r.combined, (await B.items()).map((i) => [i.qty, i.notes.trim()]).sort()]).toEqual([[], 2, 1, [[3, 'mine'], [4, 'later']]]);
    // Undo is still right for both.
    const u = await c.m.undoMove(a, b, 'm');
    expect([u.left, (await A.items()).map((i) => [i.id, i.qty, i.notes]), (await B.items()).map((i) => i.qty)]).toEqual([[], [['1', 4, 'later'], ['1b', 1, 'mine']], [2]]);
  });
  it('both edited, and there it is the quantity: said, and nothing is touched', async () => {
    const x = await two(), { c, a, b, A, B } = x;
    await A.save(full('1')); await B.save(theirs());
    await between(x, ['1']);
    await A.edit('1', { qty: 5 }); await B.edit('t', { qty: 9 });
    const r = await c.m.moveItems(a, b, ['1']);
    expect([r.done, r.left.map((i) => i.id), (await A.items())[0]!.qty, (await B.items())[0]!.qty]).toEqual([[], ['1'], 5, 9]);
  });
  it('the combined line was deleted there: the item comes as a new line', async () => {
    const x = await two(), { c, a, b, A, B } = x;
    await A.save(full('1')); await B.save(theirs());
    await between(x, ['1']);
    await B.remove('t');
    await c.m.moveItems(a, b, ['1']);
    expect([await A.items(), (await B.items()).map((i) => i.qty)]).toEqual([[], [4]]);
  });
});

describe('undo', () => {
  it('a move: everything is as it was, on both lists', async () => {
    const { c, a, b, A, B } = await two();
    await A.save(full('1'), full('2')); await B.save(theirs());
    const before = [await A.items(), (await B.items()).map(same)];
    const r = await c.m.moveItems(a, b, ['1', '2']), u = await c.m.undoMove(a, b, r.by);
    expect([u.done.sort(), u.combined, u.left]).toEqual([['1', '2'], 1, []]);
    expect([await A.items(), (await B.items()).map(same)]).toEqual(before);
    expect([await c.db(a).deleted.count(), await c.db(b).deleted.count()]).toEqual([0, 0]);
    expect((await c.m.undoMove(a, b, r.by)).done).toEqual([]); // the second click
    expect((await A.items()).length).toBe(2);
  });
  it('a copy: the copy goes, the source is not touched, and a combined line gets its history back', async () => {
    const { c, a, b, A, B } = await two();
    await A.save(full('1'), full('2')); await B.save(theirs());
    const r = await c.m.moveItems(a, b, ['1', '2'], { copy: true });
    expect([(await B.items()).length, (await B.item('t'))!.priceHistory.length]).toEqual([2, 3]);
    await A.edit('1', { qty: 9 });
    await c.m.undoMove(a, b, r.by);
    expect([(await B.items()).map(same), (await A.items()).map((i) => i.qty)]).toEqual([[same(theirs())], [9, 4]]);
  });
  it('changed meanwhile, deleted or moved on: said, and nothing changes for that item', async () => {
    const { c, a, b, A, B } = await two(true);
    await A.save(...['1', '2', '3', '4', '5'].map((n) => full(n))); await B.save(theirs());
    const r = await c.m.moveItems(a, b, ['1', '2', '3', '4', '5']), at = async (n: string) => (await B.items()).find((i) => i.name === 'Item ' + n)!.id;
    await B.edit('t', { notes: 'later' });
    await B.edit(await at('2'), { status: 'bought' });
    await B.remove(await at('3'));
    await c.m.moveItems(b, a, [await at('4')]);
    const u = await c.m.undoMove(a, b, r.by);
    expect([u.done, u.left.map((i) => i.id).sort()]).toEqual([['5'], ['1', '2', '3', '4']]);
    expect((await A.items()).map((i) => i.name).sort()).toEqual(['Item 4', 'Item 5']);
    expect((await B.items()).map((i) => [i.name, i.qty, i.status, i.notes]).sort()).toEqual([['Item 1', 6, 'in-cart', 'later'], ['Item 2', 4, 'bought', 'mine']]);
  });
  it('what only the sync wrote differently is no change', async () => {
    const { c, a, b, A, B } = await two(true);
    await A.save(full('1', { tags: ['a, b'] }));
    const r = await c.m.moveItems(a, b, ['1']);
    await go(B.open());
    await B.edit(r.done[0]!, { tags: ['a b'] }); // as Notion gives it back
    expect((await c.m.undoMove(a, b, r.by)).left).toEqual([]);
  });
  it('being edited on the other list: nothing is undone, and it can be tried again', async () => {
    const { c, a, b, A, B } = await two();
    await A.save(full('1'));
    const r = await go(c.m.runOrder({ from: a, to: b, ids: ['1'] }));
    let asked: any;
    c.outside.page = async (m) => { asked = m; return 'Item 1'; };
    const u = await go(c.m.runOrder({ from: a, to: b, ids: [], undo: r.moved!.by }));
    expect([asked, u.moved!.open, (await B.items()).length]).toEqual([{ type: 'unsaved', list: b, ids: r.moved!.done }, 'Item 1', 1]);
    await vi.advanceTimersByTimeAsync(2000); await turns();
    const [note] = [...c.stored].filter(([k]) => k.startsWith('moveOrder:')).map(([, v]) => (v as any).said);
    expect(note).toEqual({ title: 'The move to "B" was not undone', text: 'You were editing "Item 1". Save or cancel that first.', list: b });
    c.outside.page = async () => undefined;
    expect((await go(c.m.runOrder({ from: a, to: b, ids: [], undo: r.moved!.by }))).moved!.done).toEqual(['1']);
  });
  it.each(['nothing', 'edited there', 'deleted there'])('stopped at any step of it, then %s: never lost, never twice', async (then) => {
    let ended = false;
    for (let n = 1; !ended; n++) {
      const { c, a, b, A, B } = await two(true);
      await A.save(full('1'), full('2')); await B.save(theirs());
      const r = await c.m.moveItems(a, b, ['1', '2']), back = stopAt(c, n, a, b);
      void c.m.runOrder({ from: a, to: b, ids: [], undo: r.by }).then(() => { ended = true; });
      await turns(); await vi.advanceTimersByTimeAsync(7000); await turns();
      back();
      await c.restart();
      minutes(1);
      const there = (await B.items()).find((i) => i.name === 'Item 2');
      if (then === 'edited there') { if (there) await B.edit(there.id, { notes: 'later' }); }
      if (then === 'deleted there') { if (there) await B.remove(there.id); }
      const began = [...c.stored.keys()].some((k) => k.startsWith('moveOrder:'));
      await go(c.m.resumeOrders());
      const [onA, onB] = [(await A.items()).map((i) => i.id), await B.items()], left = onB.filter((i) => i.name === 'Item 2').length;
      const sum = [...(await A.items()), ...onB].filter((i) => i.name === 'Item 1').reduce((s, i) => s + i.qty, 0);
      expect(sum, 'stopped at ' + n).toBe(6);
      if (began || ended) {
        expect([onA.includes('1'), onB.find((i) => i.id === 't')!.qty], 'stopped at ' + n).toEqual([true, 2]);
        if (then === 'nothing') expect([onA, left]).toEqual([['1', '2'], 0]);
        if (then === 'edited there' && there) expect([onA.includes('2'), left]).toEqual([false, 1]);
      }
      if (then !== 'deleted there') expect(Number(onA.includes('2')) + left).toBe(1);
      c.m.closeAll();
      expect(n).toBeLessThan(80);
    }
  });
});

describe('cut off in 1.7.0 at any step, then moved by 1.8.0', () => {
  const sum = (its: Item[], name: string) => its.filter((i) => i.name === name).map((i) => i.qty);
  /** Its move, stopped at step n. True when it ended before. */
  async function old(x: Awaited<ReturnType<typeof two>>, n: number, o: object = {}) {
    let ended = false;
    const back = stopAt(x.c, n, x.a, x.b);
    void x.c.m.moveItems170(x.a, x.b, ['1', '2'], o).then(() => { ended = true; });
    await turns(60); back(); await x.c.restart();
    return ended;
  }
  it.each(['nothing', 'another quantity on the source', 'edited, moved by 1.7.0 again and cut off again'])('and before that %s: every quantity is there once, and Undo works', async (then) => {
    let arrived = 0;
    for (let n = 1, ended = false; !ended; n++) for (let again = 1, over = false; !over; again++) {
      const x = await two(), { c, a, b, A, B } = x, at = `stopped at ${n}, ${again}`;
      await A.save(full('1'), full('2'));
      ended = await old(x, n);
      const edit = !!(await A.item('1')) && then !== 'nothing', qty = edit ? 7 : 4;
      if (edit) await A.edit('1', { qty });
      over = !then.startsWith('edited') || (await old(x, again));
      const left = (await A.items()).length;
      if (left && (await B.items()).length === 2) arrived++;
      const r = await c.m.moveItems(a, b, ['1', '2']), on = await B.items();
      expect([await A.items(), r.left, r.combined, sum(on, 'Item 1'), sum(on, 'Item 2')], at).toEqual([[], [], 0, [qty], [4]]);
      expect([...c.stored.keys()].filter((k) => k.startsWith('moving:')), at).toEqual([]);
      const u = await c.m.undoMove(a, b, r.by);
      expect([u.done.length, (await A.items()).length, (await B.items()).length], at).toEqual([left, left, 2 - left]);
      c.m.closeAll();
      expect(n + again).toBeLessThan(60);
    }
    expect(arrived).toBeGreaterThan(0); // between the two writes
  });
  it('beside an equal line, and with the worker stopped again in 1.8.0', async () => {
    for (let n = 1, ended = false; !ended; n++) for (let again = 1, over = false; !over; again++) {
      const x = await two(), { c, a, b, A, B } = x;
      await A.save(full('1'), full('2')); await B.save(theirs());
      ended = await old(x, n, { anyway: true });
      const back = stopAt(c, again, a, b);
      void c.m.moveItems(a, b, ['1', '2'], { by: 'm' }).then(() => { over = true; });
      await turns(60); back(); await c.restart();
      await c.m.moveItems(a, b, ['1', '2']);
      const on = await B.items(), at = `stopped at ${n}, ${again}`;
      expect([await A.items(), sum(on, 'Item 1').reduce((s, q) => s + q, 0), sum(on, 'Item 2')], at).toEqual([[], 6, [4]]);
      c.m.closeAll();
      expect(n + again).toBeLessThan(60);
    }
  });
});

it('tried again with another mark after it was cut off: Undo of the second try takes it back', async () => {
  for (let n = 1, ended = false; !ended; n++) {
    const { c, a, b, A, B } = await two();
    await A.save(full('1'), full('2')); await B.save(theirs());
    const back = stopAt(c, n, a, b);
    void c.m.moveItems(a, b, ['1', '2'], { by: 'first' }).then(() => { ended = true; });
    await turns(60); back(); await c.restart();
    const left = (await A.items()).length;
    await c.m.moveItems(a, b, ['1', '2'], { by: 'second' });
    const u = await c.m.undoMove(a, b, 'second');
    // Gone from the source already: that was the first try, or it was only not noted yet.
    if (left) expect([u.done.length, (await A.items()).map(same), (await B.items()).map(same)], 'stopped at ' + n).toEqual([2, [full('1'), full('2')].map(same), [same(theirs())]]);
    c.m.closeAll();
  }
});

describe('undo with both lists in Notion', () => {
  const settled = async ({ A, B, dsA, dsB }: Awaited<ReturnType<typeof two>>) => {
    for (let i = 0; i < 3; i++) { minutes(6); await go(A.open()); await go(B.open()); }
    expect([await A.waiting(), await B.waiting()]).toEqual([[], []]);
    expect([rows(dsA), rows(dsB)]).toEqual([(await A.items()).map((i) => [i.id, i.qty]).sort(), (await B.items()).map((i) => [i.id, i.qty]).sort()]);
  };
  it('after the rows reached Notion: the new row goes, the old item gets a row again, and the quantity is put right', async () => {
    const x = await two(true), { c, a, b, A, B, dsA, dsB } = x;
    await go((await A.save(full('1'), full('2')))()); await go((await B.save(theirs()))());
    const before = (await A.items()).map(same);
    minutes(1);
    const r = await go(c.m.runOrder({ from: a, to: b, ids: ['1', '2'] }));
    await go(A.open()); await go(B.open());
    expect([rows(dsA), rows(dsB).map(([, q]) => q).sort()]).toEqual([[], [4, 6]]);
    const u = await go(c.m.runOrder({ from: a, to: b, ids: [], undo: r.moved!.by }));
    expect([u.moved!.done.length, u.moved!.left]).toEqual([2, []]);
    await settled(x);
    expect([rows(dsA), rows(dsB)]).toEqual([[['1', 4], ['2', 4]], [['t', 2]]]);
    expect((await A.items()).map(same)).toEqual(before);
  });
  it('before the first delete was sent: the old rows are used again', async () => {
    const x = await two(true), { c, a, b, A, B, dsA } = x;
    await go((await A.save(full('1')))());
    const page = notion.rows(dsA)[0]!.id, r = await c.m.moveItems(a, b, ['1']);
    await c.m.undoMove(a, b, r.by);
    await settled(x);
    expect([notion.rows(dsA)[0]!.id, notion.pages.get(page)!.in_trash, (await B.items()).length]).toEqual([page, false, 0]);
  });
  it('an edit that was not sent yet is still one after a move and Undo, whatever the pass was doing', async () => {
    for (const during of [false, true]) {
      const x = await two(true), { c, a, b, A, dsA } = x;
      await go((await A.save(full('0'), full('1')))());
      minutes(1);
      await A.edit('1', { qty: 9 });
      const r = await c.m.moveItems(a, b, ['0', '1']);
      let undo: Promise<unknown> | undefined;
      // The pass has read which rows have to go, and is at the first one.
      if (during) notion.before = async (method: string) => { if (method === 'PATCH') undo ??= c.m.undoMove(a, b, r.by); await undo; };
      else await c.m.undoMove(a, b, r.by);
      await go(A.open());
      expect(!!undo).toBe(during);
      notion.before = undefined as any;
      await settled(x);
      expect(rows(dsA)).toEqual([['0', 4], ['1', 9]]);
    }
  });
  it.each([['alone', 'Status'], ['alone', 'Notes'], ['combined', 'Status'], ['combined', 'Notes'], ['combined', 'Qty']])('%s, and someone changed the %s there right before, which nobody has read yet: it stays', async (how, column) => {
    const x = await two(true), { c, a, b, A, B, dsB } = x;
    await go((await A.save(full('1')))()); if (how === 'combined') await go((await B.save(theirs()))());
    const r = await go(c.m.runOrder({ from: a, to: b, ids: ['1'] }));
    await go(B.open()); await go(A.open());
    minutes(1);
    notion.edit(notion.rows(dsB)[0]!.id, { [column]: { Status: cell.select('bought'), Notes: cell.text('paid by Dad'), Qty: cell.number(10) }[column]! });
    const u = await go(c.m.runOrder({ from: a, to: b, ids: [], undo: r.moved!.by }));
    expect([u.moved!.done, u.moved!.left.length]).toEqual([[], 1]);
    await settled(x);
    expect(await A.items()).toEqual([]);
    expect(await B.items()).toMatchObject([{ Status: { status: 'bought' }, Notes: { notes: 'paid by Dad' }, Qty: { qty: 10 } }[column]!]);
  });
  it('offline it does not wait longer than a move, and what someone changed on a combined line comes later', async () => {
    const x = await two(true), { c, a, b, A, B, dsB } = x;
    await go((await A.save(full('1')))()); await go((await B.save(theirs()))());
    const r = await go(c.m.runOrder({ from: a, to: b, ids: ['1'] }));
    await go(B.open()); await go(A.open());
    minutes(1);
    notion.edit(notion.rows(dsB)[0]!.id, { Status: cell.select('bought'), Qty: cell.number(10) });
    notion.before = () => new Promise(() => {});
    const start = Date.now(), u = await go(c.m.runOrder({ from: a, to: b, ids: [], undo: r.moved!.by }));
    expect([u.moved!.done, Date.now() - start < 7000]).toEqual([['1'], true]);
    notion.before = undefined as any;
    await c.restart();
    await settled(x);
    expect([(await A.items()).map((i) => i.qty), (await B.items()).map((i) => [i.status, i.qty])]).toEqual([[4], [['bought', 2]]]); // the quantity from before the move
  });
  it.each(['dropped', 'bought'])('offline, a line that only the move had made goes away with what someone changed on it, but not when it is "bought" (%s); the item is back as it was', async (status) => {
    const x = await two(true), { c, a, b, A, B, dsB } = x;
    await go((await A.save(full('1')))());
    const before = (await A.items()).map(same), r = await go(c.m.runOrder({ from: a, to: b, ids: ['1'] }));
    await go(B.open()); await go(A.open());
    minutes(1);
    notion.edit(notion.rows(dsB)[0]!.id, { Status: cell.select(status) });
    notion.before = () => new Promise(() => {});
    await go(c.m.runOrder({ from: a, to: b, ids: [], undo: r.moved!.by }));
    notion.before = undefined as any;
    await c.restart();
    await settled(x);
    expect((await A.items()).map(same)).toEqual(before);
    expect([(await B.items()).map((i) => i.status), notion.rows(dsB).length]).toEqual(status === 'bought' ? [['bought'], 1] : [[], 0]);
  });
  it.each(['the next sync works', 'the next one fails too', 'the worker stops right after Undo', 'the worker stops during Undo'])('a busy Notion refused the delete, and %s: an edit that was not sent yet is still one', async (then) => {
    for (let n = 1, ended = false; !ended; n++) {
      const x = await two(true), { c, a, b, A, dsA } = x;
      await go((await A.save(full('1')))());
      minutes(1);
      await A.edit('1', { qty: 9, notes: 'only here' });
      minutes(1);
      const r = await c.m.moveItems(a, b, ['1']), busy = (on: boolean) => vi.stubGlobal('fetch', on ? async (u: any, i: any) => (i?.method === 'PATCH' ? new Response('{}', { status: 503 }) : notion.fetch(u, i)) : notion.fetch);
      busy(true);
      await go(A.open()).catch(() => {});
      expect(await c.db(a).deleted.toArray()).toMatchObject([{ id: '1', sent: true }]);
      if (then !== 'the next one fails too') busy(false);
      if (then === 'the worker stops during Undo') {
        const back = stopAt(c, n, a, b);
        void c.m.runOrder({ from: a, to: b, ids: [], undo: r.by }).then(() => { ended = true; });
        await turns(60); await vi.advanceTimersByTimeAsync(9000); await turns(60);
        back(); await c.restart();
        if (![...c.stored.keys()].some((k) => k.startsWith('moveOrder:')) && !(await A.items()).length) { c.m.closeAll(); continue; } // never began
        await go(c.m.resumeOrders());
      } else { await c.m.undoMove(a, b, r.by); ended = true; }
      if (then === 'the worker stops right after Undo') await c.restart();
      if (then === 'the next one fails too') { await go(A.open()).catch(() => {}); await go(A.open()).catch(() => {}); busy(false); await c.restart(); }
      await settled(x);
      expect([(await A.items()).map((i) => [i.qty, i.notes]), rows(dsA)], 'stopped at ' + n).toEqual([[[9, 'only here']], [['1', 9]]]);
      c.m.closeAll();
      expect(n).toBeLessThan(80);
    }
  });
  it('another person changed the combined line in Notion meanwhile: that stays, and it is said', async () => {
    const x = await two(true), { c, a, b, A, B, dsB } = x;
    await go((await A.save(full('1')))()); await go((await B.save(theirs()))());
    const r = await go(c.m.runOrder({ from: a, to: b, ids: ['1'] }));
    await go(B.open());
    minutes(1);
    notion.edit(notion.rows(dsB)[0]!.id, { Qty: cell.number(7) });
    await go(B.open());
    const u = await go(c.m.runOrder({ from: a, to: b, ids: [], undo: r.moved!.by }));
    expect([u.moved!.done, u.moved!.left.length]).toEqual([[], 1]);
    await settled(x);
    expect([(await A.items()).length, (await B.items())[0]!.qty]).toEqual([0, 7]);
  });
  it('while a pass runs: Undo between any two requests of it, and with the worker stopped there', async () => {
    for (const restart of [false, true]) {
      let during = true;
      for (let n = 1; during; n++) {
        const x = await two(true), { c, a, b, A, B } = x;
        await go((await A.save(full('1'), full('2')))()); await go((await B.save(theirs()))());
        minutes(1);
        const r = await c.m.moveItems(a, b, ['1', '2']);
        let calls = 0, undo: Promise<unknown> | undefined;
        notion.before = async () => {
          if (++calls !== n) return;
          undo = c.m.undoMove(a, b, r.by);
          await undo;
          if (restart) await new Promise(() => {});
        };
        const passes = Promise.all([A.open(), B.open()].map((p) => p.catch(() => {})));
        if (restart) await vi.advanceTimersByTimeAsync(20_000); else await go(passes);
        during = !!undo;
        await undo;
        notion.before = undefined as any;
        if (restart) { const now = Date.now(); vi.clearAllTimers(); vi.setSystemTime(now); await c.restart(); }
        if (during) {
          await settled(x);
          expect([(await A.items()).map((i) => [i.id, i.qty]), (await B.items()).map((i) => [i.id, i.qty])], `request ${n}, restart ${restart}`).toEqual([[['1', 4], ['2', 4]], [['t', 2]]]);
        }
        c.m.closeAll();
        expect(n).toBeLessThan(80);
      }
    }
  });
  it.each(Array.from({ length: 60 }, (_, i) => i + 1))('moves, deletes, undo, edits, syncs and stops in any order, seed %i', async (seed) => {
    let s = seed * 104729;
    const rnd = (n: number) => { s = (s * 1103515245 + 12345) % 2147483648; return Math.floor((s / 2147483648) * n); };
    const x = await two(true), { c, a, b, A, B } = x, saved = new Map<string, number>(), log: string[] = [];
    let last: { from: ListId; to: ListId; by: string; copy: boolean } | undefined, gone: { L: typeof A; by: string; items: Item[] } | undefined;
    const add = (name: string, n: number) => saved.set(name, (saved.get(name) ?? 0) + n);
    const totals = async () => { const t = new Map<string, number>(); for (const i of [...(await A.items()), ...(await B.items())]) t.set(i.name, (t.get(i.name) ?? 0) + i.qty); return Object.fromEntries([...t].sort()); };
    const wanted = () => Object.fromEntries([...saved].filter(([, n]) => n).sort());
    const again = async () => { const now = Date.now(); vi.clearAllTimers(); vi.setSystemTime(now); await c.restart(); };
    for (let step = 0; step < 40; step++) {
      const from = rnd(2) ? a : b, to = from === a ? b : a, L = from === a ? A : B, own = await L.items(), it = own[rnd(own.length)], w = rnd(13);
      if (w < 3 || !it) { const p = String(rnd(3)), q = 1 + rnd(4), i = { ...full(p), id: 's' + step, qty: q }; add(i.name, q); const tell = await L.save(i); if (rnd(2)) void tell().catch(() => {}); log.push(`save ${i.id} ${q}`); }
      else if (w === 3) { const tell = await L.edit(it.id, { notes: ['mine', 'other'][rnd(2)]! }); if (rnd(2)) void tell().catch(() => {}); log.push('edit ' + it.id); }
      else if (w === 4) { const q = 1 + rnd(4); add(it.name, q - it.qty); await L.edit(it.id, { qty: q }); log.push(`qty ${it.id} ${q}`); }
      else if (w < 8) {
        const ids = own.filter(() => rnd(2)).map((i) => i.id), stop = rnd(3) === 0;
        const order = { from, to, ids, fresh: !!rnd(2) }, key = 'moveOrder:' + step;
        log.push(`move ${ids} to ${to === a ? 'A' : 'B'}${stop ? ', stopped' : ''}`);
        if (stop) {
          const back = stopAt(c, 1 + rnd(14), a, b);
          void c.m.runOrder(order, key).catch(() => {});
          await turns(60); await vi.advanceTimersByTimeAsync(rnd(7000)); await turns(60);
          back(); await again(); await go(c.m.resumeOrders());
        } else await go(c.m.runOrder(order, key));
        last = { from, to, by: key, copy: false };
      } else if (w < 10 && last) {
        const stop = rnd(3) === 0;
        log.push('undo' + (stop ? ', stopped' : ''));
        if (stop) {
          const back = stopAt(c, 1 + rnd(12), a, b);
          void c.m.runOrder({ ...last, ids: [], undo: last.by }).catch(() => {});
          await turns(60); await vi.advanceTimersByTimeAsync(rnd(2000)); await turns(60);
          back(); await again(); await go(c.m.resumeOrders());
        } else await go(c.m.runOrder({ ...last, ids: [], undo: last.by }));
      } else if (w === 10) {
        const ids = own.filter(() => rnd(3) === 0).map((i) => i.id);
        gone = { L, by: await L.del(...ids), items: own.filter((i) => ids.includes(i.id)) };
        for (const i of gone.items) add(i.name, -i.qty);
        log.push(`delete ${ids}`);
      } else if (w === 11 && gone) {
        const { L, by, items } = gone, list = L === A ? a : b;
        await go(c.m.runOrder({ from: list, to: list, ids: [], undo: by }));
        for (const i of items) add(i.name, i.qty);
        gone = undefined;
        log.push('undo the delete');
      } else { log.push('sync'); if (rnd(2)) await go(L.open()); else void L.open().catch(() => {}); }
      expect(await totals(), log.join('\n')).toEqual(wanted());
      if (rnd(3) === 0) minutes(rnd(4));
      if (rnd(3) === 0) await vi.advanceTimersByTimeAsync(rnd(3000));
    }
    await again(); await go(c.m.resumeOrders());
    await settled(x);
    expect(await totals(), log.join('\n')).toEqual(wanted());
  });
});
