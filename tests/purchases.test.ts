import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { stateText } from '../src/entrypoints/popup/orders';
import { emptyExtracted, type Extracted } from '../src/lib/extracted';
import type { ListId } from '../src/lib/lists';
import { sameInfo } from '../src/lib/merge';
import { matchPurchases, waitingOn, type Part, type Purchase } from '../src/lib/purchases';
import { ItemSchema, type Item } from '../src/lib/schema';
import { PROPERTIES } from '../src/sinks/rows';
import { undoneText } from '../src/ui/sort-words';
import { cell, NotionSim } from './notion-sim';
import { computer, full, go, type Computer } from './sync-client';

const SITE = 's.test', RED = [{ name: null, value: 'Red' }], ARRIVED = '2026-12-10T00:00:00.000Z';
const ex = (orderId: string | undefined, o: Partial<Extracted> = {}): Extracted => ({ ...emptyExtracted(), name: 'Item 1', price: 80, currency: 'THB', url: 'https://s.test/p/1', image: 'https://s.test/i.jpg', productId: '1', variants: RED, qty: 2, seller: 'Shop A',
  ...(orderId && { orderId }), orderStatus: 'Done', orderSeen: ARRIVED, ...o });
const line = (id: string, o: Partial<Item> = {}): Item => full('1', { id, seller: 'Shop A', project: 'P', capturedAt: '2026-01-03T00:00:00.000Z', ...o });
const meta = { site: SITE, adapterVersion: 's.test@1', recordedBy: 'Som' };

/** Record these rows on a list, all ticked. Gives the purchases, in the order of the rows. */
async function record(c: Computer, rows: Extracted[], list: ListId = c.m.MAIN) {
  const before = new Set(await c.db(list).purchases.toCollection().primaryKeys());
  await c.m.recordPurchases(list, { ...meta, rows, ticked: rows.map((_, i) => i) });
  const fresh = (await c.db(list).purchases.toArray()).filter((p) => !before.has(p.id));
  return rows.map((r) => fresh.splice(fresh.findIndex((p) => p.orderId === r.orderId && p.qty === r.qty && p.name === (r.name ?? '')), 1)[0]!);
}
/** Only the list where each row is recorded. */
const recordedOn = async (c: Computer, rows: Extracted[], site: string) => (await c.m.recordedRows(rows, site)).map((x) => x?.list);
async function start(...items: Item[]) {
  const c = await computer();
  if (items.length) await c.save(...items);
  const main = c.m.MAIN;
  return {
    c, main, db: c.m.db,
    get: (id: string) => c.db(main).purchases.get(id) as Promise<Purchase>,
    confirm: (p: Purchase, ...parts: Part[]) => c.m.confirmPurchases(main, [{ id: p.id, parts }]),
    undo: (p: Purchase) => c.m.undoPurchase(main, p.id),
  };
}
const separate = (qty: number, project: string | null = null, tags: string[] = []): Part => ({ line: null, qty, project, tags });
const brief = (items: Item[]) => items.map((x) => [x.status, x.qty, (x.orders ?? []).map((o) => o.id + o.qty).join()].join(' ').trim()).sort();
const sum = (items: Item[], status: Item['status']) => items.filter((x) => x.status === status).reduce((n, x) => n + x.qty, 0);
/** Without what a click may touch in any case. */
const plainLine = ({ updatedAt, ...it }: Item) => it;

describe('the database', () => {
  it('gets the table without a change to anything else, and the version before can still open it', async () => {
    class Before extends Dexie {
      constructor(name: string) {
        super(name);
        this.version(1).stores({ items: 'id, site, project, status, *tags, updatedAt' });
        this.version(2).stores({ items: 'id, productKey, site, project, status, *tags, updatedAt', itemsV1: 'id' });
        this.version(3).stores({ rows: '[ds+id], ds', deleted: '[ds+id], ds' });
      }
    }
    const at = 'upgrade-' + process.pid, old = new Before(at), stores = ['items', 'itemsV1', 'rows', 'deleted'];
    await old.table('items').bulkPut([line('a', { orders: [{ id: 'A', qty: 1 }] }), line('b', { status: 'bought' })]);
    await old.table('itemsV1').put({ id: 'v1', any: 1 });
    await old.table('rows').put({ ds: 'd', id: 'a', pageId: 'p', created: '', edited: '', seen: {}, mine: {} });
    await old.table('deleted').put({ ds: 'd', id: 'z' });
    const all = (d: any) => Promise.all(stores.map((s) => d.table(s).toArray())), was = await all(old);
    old.close();
    const { OpenCartDB } = await import('../src/lib/db'), d = new OpenCartDB(at);
    await d.open();
    expect([d.verno, await all(d), await d.purchases.count()]).toEqual([4, was, 0]);
    await d.purchases.put({ id: 'p', state: 'to-sort' } as Purchase);
    d.close();
    const back = new Before(at);
    expect(await all(back)).toEqual(was);
    back.close();
    const again = new OpenCartDB(at);
    expect(await again.purchases.count()).toBe(1);
    again.close();
  });
  it('a product key follows the adapters, as on lines', async () => {
    const s = await start(), [p] = await record(s.c, [ex('A')]);
    await s.db.purchases.update(p!.id, { productKey: 'old' });
    await s.c.m.correctKeys(s.db);
    expect(await s.get(p!.id)).toEqual(p);
  });
});

describe('recording', () => {
  it('keeps the named values, and changes no line', async () => {
    const s = await start(line('L')), row = { ...ex('A', { variants: [{ ...RED[0]!, driver: 'x' } as any] }), phone: 'x', description: 'x' } as Extracted;
    expect(await s.c.m.recordPurchases(s.main, { ...meta, rows: [row, ex('B')], ticked: [0] })).toEqual({ recorded: 1, already: 0, toSort: 1 });
    const [p] = await s.db.purchases.toArray();
    expect(p).toEqual({ id: p!.id, site: SITE, orderId: 'A', row: 0, productId: '1', productKey: line('L').productKey, name: 'Item 1', variants: RED, url: 'https://s.test/p/1', image: 'https://s.test/i.jpg', seller: 'Shop A',
      qty: 2, price: 80, currency: 'THB', orderStatus: 'Done', orderSeen: ARRIVED, recordedAt: p!.recordedAt, recordedBy: 'Som', adapterVersion: 's.test@1', state: 'to-sort' });
    expect(await s.c.items()).toEqual([line('L')]);
  });
  it('without a certain id nothing is made up; only web links are kept', async () => {
    const s = await start(), [p] = await record(s.c, [ex('A', { productId: null, url: 'javascript:alert(1)', image: 'data:x', orderStatus: 'Odd words' })]);
    expect(p).toMatchObject({ productId: null, productKey: null, url: '', image: null, orderStatus: 'Odd words' });
  });
  it.each([['quantity', { qty: null }], ['quantity', { qty: 0 }], ['order number', { orderId: undefined }]])('a row without %s stops it, and nothing is kept', async (what, o) => {
    const s = await start();
    await expect(s.c.m.recordPurchases(s.main, { ...meta, rows: [ex('A'), ex('B', o)], ticked: [0, 1] })).rejects.toThrow(what);
    expect(await s.db.purchases.count()).toBe(0);
    expect(await s.c.m.recordPurchases(s.main, { ...meta, rows: [ex('A'), ex('B', o)], ticked: [0] })).toMatchObject({ recorded: 1 });
  });
  it('recorded before: in any list and any state', async () => {
    const s = await start(), b = (await s.c.m.addList('B')).id, rows = ['A', 'B', 'C', 'D'].map((o) => ex(o)), look = () => recordedOn(s.c, rows, SITE);
    const [ignored] = await record(s.c, [rows[0]!]), [sorted] = await record(s.c, [rows[1]!], b);
    await record(s.c, [rows[2]!], b);
    await s.c.m.ignorePurchase(s.main, ignored!.id);
    await s.c.m.confirmPurchases(b, [{ id: sorted!.id, parts: [separate(2)] }]);
    expect(await look()).toEqual([s.main, b, b, undefined]);
    expect(await s.c.m.recordPurchases(s.main, { ...meta, rows, ticked: [0, 1, 2, 3, 3] })).toEqual({ recorded: 1, already: 3, toSort: 1 });
    expect(await recordedOn(s.c, [ex('A', { productId: '2' }), ex('A', { variants: [] }), ex(undefined)], SITE)).toEqual([undefined, undefined, undefined]);
    expect(await recordedOn(s.c, rows, 'other.test')).toEqual([undefined, undefined, undefined, undefined]);
  });
  it('the same product twice in one order is two rows', async () => {
    const s = await start(), rows = [ex('A'), ex('A'), ex('A', { qty: 5 })], look = (r = rows) => recordedOn(s.c, r, SITE).then((x) => x.map(Boolean));
    await s.c.m.recordPurchases(s.main, { ...meta, rows, ticked: [1] });
    expect(await look()).toEqual([false, true, false]);
    const [p] = await s.db.purchases.toArray();
    expect(p!.row).toBe(1);
    // Sorting it puts the order on lines, here and in a copy elsewhere. That is the same row, not one of the others.
    await s.confirm(p!, separate(1), separate(1, 'X'));
    const b = (await s.c.m.addList('B')).id;
    await s.c.m.moveItems(s.main, b, (await s.c.items()).map((x) => x.id), { copy: true });
    expect(await look()).toEqual([false, true, false]);
    await s.c.m.moveItems(s.main, (await s.c.m.addList('C')).id, (await s.c.items()).slice(0, 1).map((x) => x.id));
    expect(await look()).toEqual([false, true, false]);
    await s.c.m.recordPurchases(b, { ...meta, rows, ticked: [0, 2] });
    expect(await look()).toEqual([true, true, true]);
    expect(await look([ex('A'), ex('A', { qty: 4 })])).toEqual([true, true]); // a part of the order was cancelled since
  });
  it('also by the order on a line, as after a backup, and only for its product', async () => {
    const s = await start(line('L', { status: 'bought', orders: [{ id: 'A', qty: 2 }] }));
    expect(await recordedOn(s.c, [ex('A'), ex('A', { productId: '2' })], SITE)).toEqual([s.main, undefined]);
    // Sorted to a line with no choice.
    expect(await recordedOn(s.c, [ex('A', { variants: [{ name: null, value: 'Blue' }] })], SITE)).toEqual([s.main]);
    // Two choices of it in the order: the line does not say which.
    expect(await recordedOn(s.c, ['Blue', 'Green'].map((value) => ex('A', { variants: [{ name: null, value }] })), SITE)).toEqual([undefined, undefined]);
  });
  it('a row whose id was read only one of the two times is the same row', async () => {
    const s = await start(), rows = [ex('A'), ex('B', { productId: null, name: 'Stainless pipe 304...' })];
    await record(s.c, rows);
    expect(await recordedOn(s.c, [ex('A', { productId: null }), ex('B', { name: 'Stainless pipe 304 seamless' })], SITE)).toEqual([s.main, s.main]);
  });
  it('two popups at once record a row once, on one list and on two', async () => {
    const s = await start(), b = (await s.c.m.addList('B')).id, o = { ...meta, rows: [ex('A'), ex('A')], ticked: [0, 1] };
    const both = await Promise.all([s.c.m.recordPurchases(s.main, o), s.c.m.recordPurchases(b, o)]);
    expect(both.map((r) => [r.recorded, r.already])).toEqual([[2, 0], [0, 2]]);
    // The same list: the transaction alone is enough.
    vi.stubGlobal('navigator', { locks: { request: (_: string, fn: () => unknown) => fn() } });
    try {
      const o2 = { ...o, rows: [ex('C')], ticked: [0] }, two = await Promise.all([s.c.m.recordPurchases(s.main, o2), s.c.m.recordPurchases(s.main, o2)]);
      expect(two.map((r) => r.recorded).sort()).toEqual([0, 1]);
    } finally { vi.unstubAllGlobals(); }
    expect(await s.db.purchases.count()).toBe(3);
  });
});

describe('suggestions', () => {
  const buy = (id: string, o: Partial<Purchase> = {}): Purchase => ({ id, site: SITE, orderId: id, row: 0, productId: '1', productKey: line('x').productKey, name: 'Item 1', variants: RED, url: '', image: null, seller: 'Shop A', qty: 2, price: 80, currency: 'THB',
    orderSeen: ARRIVED, recordedAt: ARRIVED, recordedBy: 'Som', adapterVersion: 's.test@1', state: 'to-sort', ...o });
  const why = (lines: Item[], p = buy('A')) => matchPurchases(lines, [p])[0]!.suggestions.map((s) => s.line.id + ' ' + s.reason + (s.newer ? ' newer' : ''));
  const other = (id: string, variants: Item['variants'], o: Partial<Item> = {}) => line(id, { variants, productKey: 's.test:1:' + id, ...o });

  it('are named, the best first', () => {
    const lines = [line('unknown', { productId: 'unknown', productKey: 's.test:unknown' }), other('blue', [{ name: null, value: 'Blue' }]), other('none', []), line('dropped', { status: 'dropped' }), line('bought', { status: 'bought' }),
      line('known', { status: 'bought', orders: [{ id: 'Z', qty: 1 }] }), line('want', { status: 'want' }), line('late', { createdAt: '2026-12-11T00:00:00.000Z' }), line('cart'),
      line('else', { site: 'other.test', productKey: 'other.test:1' }), line('two', { productId: '2', productKey: 's.test:2' })];
    expect(why(lines)).toEqual(['cart same-in-cart', 'late same-in-cart newer', 'want same-want', 'bought same-bought', 'dropped same-dropped', 'none no-choice', 'blue other-choice', 'unknown looks-alike']);
  });
  it('without a certain id: name, choice and seller, and never filled in', () => {
    const p = buy('A', { productId: null, productKey: null, name: 'Stainless pipe 304...' }), lines = [line('L', { name: 'Stainless pipe 304 seamless' })];
    expect(why(lines, p)).toEqual(['L looks-alike']);
    expect(matchPurchases(lines, [p])[0]).toMatchObject({ parts: [], filled: false });
    for (const o of [{ seller: 'Shop B' }, { variants: [] }, { name: 'Something else' }, { name: '' }]) expect(why(lines, { ...p, ...o })).toEqual([]);
  });
  it('filled in only for exactly one open line of the same choice with a known quantity', () => {
    const filled = (...lines: Item[]) => matchPurchases(lines, [buy('A')])[0]!.parts.map((x) => [x.line?.id, x.qty]);
    expect(filled(line('L'))).toEqual([['L', 2]]);
    expect(filled(line('L', { status: 'want', qty: 1 }), line('B', { status: 'bought' }), other('blue', []))).toEqual([['L', 2]]);
    expect(filled(line('L', { createdAt: '2026-12-11T00:00:00.000Z' }))).toEqual([['L', 2]]); // the page says that it is newer
    for (const lines of [[line('L'), line('M', { status: 'want' })], [line('L', { qty: 0 })], [line('L', { status: 'bought' })], [line('L', { status: 'dropped' })], [other('blue', [])], []]) expect(filled(...lines)).toEqual([]);
  });
  it('rows use up a line one after the other', () => {
    const says = (qty: number, rows: number[], chosen = {}) => matchPurchases([line('L', { qty })], rows.map((n, i) => buy('ABC'[i]!, { qty: n })), chosen).map((m) => [m.parts.length, m.suggestions[0]!.left, m.taken]);
    expect(says(4, [2, 2])).toEqual([[1, 4, undefined], [1, 2, undefined]]);
    expect(says(4, [4, 4])).toEqual([[1, 4, undefined], [0, 0, 'A']]);
    expect(says(4, [3, 3, 1])).toEqual([[1, 4, undefined], [1, 1, undefined], [0, 0, 'B']]);
    // What the person chose above counts instead, also nothing.
    expect(says(4, [4, 4], { A: [] })).toEqual([[0, 4, undefined], [1, 4, undefined]]);
    expect(says(4, [4, 4], { A: [{ line: line('L'), qty: 1 }, separate(3)] })).toEqual([[2, 4, undefined], [1, 3, undefined]]);
  });
});

describe('confirming', () => {
  it.each(['in-cart', 'want', 'dropped'] as const)('a line (%s) with more keeps its id and the rest; the bought part has its project, tags and notes', async (status) => {
    const old = line('L', { qty: 6, status, orders: [{ id: 'old', qty: 1 }] }), s = await start(old), [p] = await record(s.c, [ex('A')]);
    const r = await s.confirm(p!, { line: old, qty: 2 }), made = (await s.c.items()).find((x) => x.id !== 'L')!, left = (await s.c.item('L'))!;
    expect(left).toEqual({ ...old, qty: 4, updatedAt: left.updatedAt });
    expect(made).toEqual({ ...old, id: made.id, qty: 2, status: 'bought', price: 80, priceBy: 'Som', orders: [{ id: 'A', qty: 2 }], updatedAt: made.updatedAt, priceHistory: [...old.priceHistory, { price: 80, currency: 'THB', at: made.updatedAt, by: 'Som' }] });
    expect(ItemSchema.parse(made)).toEqual(made);
    expect(r).toEqual({ done: [p!.id], changed: [], ids: [made.id, 'L'] });
    expect(await s.get(p!.id)).toMatchObject({ state: 'sorted', done: [{ how: 'split', line: made.id, from: 'L', qty: 2 }] });
  });
  it.each([2, 5])('a line of 2 becomes Bought with the quantity of the purchase (%i)', async (qty) => {
    const old = line('L', { qty: 2 }), s = await start(old), [p] = await record(s.c, [ex('A', { qty, name: 'Item 1...', url: 'https://s.test/other' })]);
    await s.confirm(p!, { line: old, qty });
    const got = (await s.c.item('L'))!;
    expect(await s.c.items()).toHaveLength(1);
    expect(got).toEqual({ ...old, qty, status: 'bought', price: 80, priceBy: 'Som', orders: [{ id: 'A', qty }], updatedAt: got.updatedAt, priceHistory: [...old.priceHistory, { price: 80, currency: 'THB', at: got.updatedAt, by: 'Som' }] });
  });
  it('a Bought line only gets the order', async () => {
    const old = line('L', { status: 'bought', qty: 7, orders: [{ id: 'Z', qty: 1 }] }), s = await start(old), [p] = await record(s.c, [ex('A')]);
    await s.confirm(p!, { line: old, qty: 2 });
    expect(await s.c.items()).toEqual([{ ...old, orders: [{ id: 'Z', qty: 1 }, { id: 'A', qty: 2 }] }]);
  });
  it('separate: a new Bought line with project and tags', async () => {
    const s = await start(line('L')), [p] = await record(s.c, [ex('A')]);
    const { ids } = await s.confirm(p!, separate(2, 'Q', ['x', 'X', 'y']));
    expect(await s.c.item(ids[0]!)).toMatchObject({ name: 'Item 1', productKey: line('L').productKey, status: 'bought', qty: 2, project: 'Q', tags: ['x', 'y'], notes: '', addedBy: 'Som', price: 80, capturedFrom: 'listing', orders: [{ id: 'A', qty: 2 }] });
    expect(await s.c.item('L')).toEqual(line('L'));
  });
  it('without a certain id: productId "unknown", and two such lines are never joined', async () => {
    const s = await start(), b = (await s.c.m.addList('B')).id, ps = await record(s.c, [ex('A', { productId: null }), ex('A', { productId: null })]);
    await s.c.m.confirmPurchases(s.main, ps.map((p) => ({ id: p.id, parts: [separate(2)] })));
    const [x, y] = await s.c.items();
    expect([x!.productId, y!.productId, sameInfo(x!, { ...y!, orders: x!.orders })]).toEqual(['unknown', 'unknown', false]);
    await s.c.m.moveItems(s.main, b, [x!.id]);
    expect(await s.c.m.moveItems(s.main, b, [y!.id])).toMatchObject({ combined: 0 });
    expect(brief(await s.c.on(b).items())).toEqual(['bought 2 A2', 'bought 2 A2']);
    // Saving one from a page finds no line to add to.
    const [z] = await s.c.on(b).items();
    expect(await s.c.m.of(b).saveItems([{ ...z!, id: 'fresh', status: 'want' }])).toMatchObject({ duplicates: [], saved: [{ merged: false }] });
  });
  it('one purchase over several lines and a separate one', async () => {
    const [L, M, B] = [line('L', { qty: 6 }), line('M', { qty: 1, status: 'want' }), line('B', { status: 'bought', qty: 3 })], s = await start(L, M, B), [p] = await record(s.c, [ex('A', { qty: 6.3 })]);
    await s.confirm(p!, { line: L, qty: 2 }, { line: M, qty: 1.1 }, { line: B, qty: 0.2 }, separate(3));
    expect(brief(await s.c.items())).toEqual(['bought 1.1 A1.1', 'bought 2 A2', 'bought 3 A0.2', 'bought 3 A3', 'in-cart 4']);
    expect(await s.undo(p!)).toMatchObject({ gone: 0, kept: 0 });
    expect((await s.c.items()).map(plainLine)).toEqual([B, L, M].map(plainLine));
  });
  it('quantities that do not add up, a line twice, and no part at all are refused', async () => {
    const L = line('L', { qty: 6 }), s = await start(L), [p] = await record(s.c, [ex('A', { qty: 4 })]);
    for (const parts of [[], [separate(3)], [separate(5)], [separate(5), separate(-1)], [separate(NaN)], [{ line: L, qty: 2 }, { line: L, qty: 2 }]] as Part[][]) await expect(s.confirm(p!, ...parts)).rejects.toThrow('add up to 4');
    expect([await s.c.items(), (await s.get(p!.id)).state]).toEqual([[L], 'to-sort']);
  });
  it.each<[string, (c: Computer) => Promise<unknown>]>([
    ['bought by someone', (c) => c.edit('L', { status: 'bought' })], ['has another quantity', (c) => c.edit('L', { qty: 5 })], ['has another price', (c) => c.edit('L', { price: 1 })], ['is gone', (c) => c.remove('L')],
  ])('the line %s: nothing is written for this purchase, and the others go on', async (_, act) => {
    const [L, M] = [line('L'), line('M', { productId: '2', productKey: 's.test:2' })], s = await start(L, M), [p, q] = await record(s.c, [ex('A', { qty: 4 }), ex('B')]);
    await act(s.c);
    const now = await s.c.item('L');
    expect(await s.c.m.confirmPurchases(s.main, [{ id: p!.id, parts: [separate(1), { line: L, qty: 3 }] }, { id: q!.id, parts: [separate(2)] }])).toMatchObject({ done: [q!.id], changed: [p!.id] });
    expect([await s.c.item('L'), (await s.c.items()).length, (await s.get(p!.id)).state]).toEqual([now, now ? 3 : 2, 'to-sort']);
  });
  it('tags and notes may change meanwhile, and stay', async () => {
    const L = line('L', { qty: 2 }), s = await start(L), [p] = await record(s.c, [ex('A')]);
    await s.c.edit('L', { notes: 'later', tags: ['new'] });
    expect(await s.confirm(p!, { line: L, qty: 2 })).toMatchObject({ changed: [] });
    expect(await s.c.item('L')).toMatchObject({ status: 'bought', notes: 'later', tags: ['new'] });
  });
  it('one that was sorted, ignored or removed in another window does nothing', async () => {
    const L = line('L'), s = await start(L), ps = await record(s.c, [ex('A'), ex('B'), ex('C')]);
    await s.confirm(ps[0]!, separate(2)); await s.c.m.ignorePurchase(s.main, ps[1]!.id); await s.c.m.removePurchase(s.main, ps[2]!.id);
    const was = await s.c.items();
    for (const p of ps) expect(await s.confirm(p, { line: L, qty: 2 })).toEqual({ done: [], changed: [p.id], ids: [] });
    expect(await s.c.items()).toEqual(was);
    const [d] = await record(s.c, [ex('D')]), twice = await Promise.all([s.confirm(d!, separate(2)), s.confirm(d!, separate(2))]);
    expect([twice.map((r) => r.done.length), (await s.c.items()).length]).toEqual([[1, 0], 3]);
  });
  it('all ticked ones at once: a line is used up in the order shown, and not twice', async () => {
    const L = line('L', { qty: 4 }), s = await start(L), ps = await record(s.c, [ex('A'), ex('B'), ex('C', { qty: 1 })]);
    const matches = matchPurchases([L], ps);
    expect(await s.c.m.confirmPurchases(s.main, ps.slice(0, 2).map((p, i) => ({ id: p.id, parts: matches[i]!.parts })).concat({ id: ps[2]!.id, parts: [{ line: L, qty: 1 }] }))).toMatchObject({ done: [ps[0]!.id, ps[1]!.id], changed: [ps[2]!.id] });
    expect(brief(await s.c.items())).toEqual(['bought 2 A2', 'bought 2 B2']);
  });
});

describe('what a row said counts on the rows above it', () => {
  it('when one of them is left out, the later ones on its lines are left out too', async () => {
    const [L, M] = [line('L', { qty: 4 }), line('M', { productId: '2', productKey: 's.test:2' })], s = await start(L, M), ps = await record(s.c, [ex('A'), ex('B'), ex('C')]);
    await s.c.m.ignorePurchase(s.main, ps[0]!.id); // in another window. The line is as it was shown.
    expect(await s.c.m.confirmPurchases(s.main, [{ id: ps[0]!.id, parts: [{ line: L, qty: 2 }] }, { id: ps[1]!.id, parts: [{ line: L, qty: 2 }] }, { id: ps[2]!.id, parts: [{ line: M, qty: 2 }] }]))
      .toMatchObject({ changed: [ps[0]!.id, ps[1]!.id], done: [ps[2]!.id] });
    expect(await s.c.item('L')).toEqual(L);
  });
});

describe('the word on an open line', () => {
  it('counts what waits for the same product and choice, and names the first', async () => {
    const s = await start(), ps = await record(s.c, [ex('A'), ex('B', { qty: 3 }), ex('C', { productId: null }), ex('D', { variants: [] }), ex('E')]);
    await s.c.m.ignorePurchase(s.main, ps[4]!.id);
    const all = await Promise.all(ps.map((p) => s.get(p.id))), lines = [line('L'), line('W', { status: 'want' }), line('B', { status: 'bought' }), line('D', { status: 'dropped' }), line('u', { productId: 'unknown' }), line('o', { productKey: 's.test:9' })];
    expect([...waitingOn(lines, all)]).toEqual(['L', 'W'].map((id) => [id, { qty: 5, id: ps[0]!.id }]));
  });
});

describe('undo', () => {
  /** L with 6, 2 of them bought by order A; or L with 2, which became bought. */
  async function sorted(qty: number, o: Partial<Item> = {}) {
    const L = line('L', { qty, ...o }), s = await start(L), [p] = await record(s.c, [ex('A')]);
    const { ids } = await s.confirm(p!, { line: L, qty: 2 });
    return { ...s, L, p: p!, part: ids[0]! };
  }
  it.each(['in-cart', 'want', 'dropped'] as const)('puts everything back: a split and a line that became bought (%s)', async (status) => {
    for (const qty of [6, 2, 1]) {
      const s = await sorted(qty, { status });
      expect(await s.undo(s.p)).toMatchObject({ gone: 0, kept: 0 });
      expect((await s.c.items()).map(plainLine)).toEqual([plainLine(s.L)]);
      expect(await s.get(s.p.id)).toEqual(s.p);
      expect(await s.undo(s.p)).toBeUndefined();
      expect(await s.confirm(s.p, { line: s.L, qty: 2 })).toMatchObject({ done: [s.p.id] });
    }
  });
  it('a separate line goes, and a Bought line only loses the order', async () => {
    const B = line('B', { status: 'bought', orders: [{ id: 'Z', qty: 1 }] }), s = await start(B), [p] = await record(s.c, [ex('A')]);
    await s.confirm(p!, { line: B, qty: 1 }, separate(1));
    await s.undo(p!);
    expect(await s.c.items()).toEqual([B]);
  });
  it('the line was edited since: tags, notes, project and a newer price stay', async () => {
    const s = await sorted(2), edit = { tags: ['new'], notes: 'later', project: 'Q' };
    await s.c.edit('L', edit);
    await s.undo(s.p);
    expect(plainLine((await s.c.item('L'))!)).toEqual(plainLine({ ...s.L, ...edit }));
    const t = await sorted(2), point = { price: 70, currency: 'THB', at: '2026-12-26T00:00:00.000Z', by: 'Dad' };
    await t.c.edit('L', { price: 70, priceBy: 'Dad', priceHistory: [...(await t.c.item('L'))!.priceHistory, point] });
    await t.undo(t.p);
    expect(await t.c.item('L')).toMatchObject({ status: 'in-cart', qty: 2, price: 70, priceBy: 'Dad', priceHistory: [...t.L.priceHistory, point] });
  });
  it('the line was deleted: only the purchase comes back, and it says so', async () => {
    for (const qty of [6, 2]) {
      const s = await sorted(qty);
      await s.c.remove(s.part);
      const was = await s.c.items();
      expect(await s.undo(s.p)).toEqual({ ids: [], gone: 1, kept: 0 });
      expect([await s.c.items(), (await s.get(s.p.id)).state]).toEqual([was, 'to-sort']);
    }
  });
  it('a line of it is on another list: nothing changes, it says where, and Undo works when it is back', async () => {
    for (const parts of [1, 2]) {
      const s = await start(), b = (await s.c.m.addList('B')).id, [p] = await record(s.c, [ex('A')]);
      await s.confirm(p!, ...(parts === 1 ? [separate(2)] : [separate(1), separate(1, 'X')]));
      await s.c.m.moveItems(s.main, b, [(await s.get(p!.id)).done![0]!.line]);
      const all = async () => [await s.c.items(), await s.c.on(b).items(), await s.get(p!.id)], was = await all();
      expect(await s.undo(p!)).toEqual({ ids: [], gone: 0, kept: 0, moved: [b] });
      expect(await all()).toEqual(was);
      await s.c.m.moveItems(b, s.main, (await s.c.on(b).items()).map((x) => x.id));
      expect(await s.undo(p!)).toMatchObject({ gone: 0, kept: 0 });
      expect([await s.c.items(), (await s.get(p!.id)).state]).toEqual([[], 'to-sort']);
    }
  });
  it('the line was moved to another list and back: it has another id, and Undo still finds it', async () => {
    for (const qty of [6, 2]) {
      const s = await sorted(qty), b = (await s.c.m.addList('B')).id;
      await s.c.m.moveItems(s.main, b, [s.part]);
      const { done } = await s.c.m.moveItems(b, s.main, (await s.c.on(b).items()).map((x) => x.id));
      expect([done.length, await s.c.item(s.part)]).toEqual([1, undefined]);
      expect(await s.undo(s.p)).toMatchObject({ gone: 0, kept: 0 });
      expect(brief(await s.c.items())).toEqual(['in-cart ' + qty]);
    }
  });
  it('the line was set to another status by hand: that stays, without the order', async () => {
    for (const qty of [6, 2]) {
      const s = await sorted(qty);
      await s.c.edit(s.part, { status: 'dropped' });
      expect((await s.c.item(s.part))!.orders).toEqual([{ id: 'A', qty: 2 }]);
      expect(await s.undo(s.p)).toMatchObject({ kept: 1, gone: 0 });
      expect(brief(await s.c.items())).toEqual(qty === 6 ? ['dropped 2', 'in-cart 4'] : ['dropped 2']);
    }
  });
  it('it was set to another status by hand, and then another purchase made it Bought: that one keeps its pieces', async () => {
    const s = await sorted(2), [q] = await record(s.c, [ex('B', { qty: 3 })]);
    await s.c.edit('L', { status: 'dropped' });
    await s.confirm(q!, { line: (await s.c.item('L'))!, qty: 3 });
    expect(await s.undo(s.p)).toMatchObject({ kept: 1, gone: 0 });
    expect(brief(await s.c.items())).toEqual(['bought 3 B3']);
    await s.undo(q!);
    expect(brief(await s.c.items())).toEqual(['dropped 2']);
  });
  it.each<[string, (c: Computer) => Promise<unknown>]>([['bought', (c) => c.edit('L', { status: 'bought' })], ['dropped', (c) => c.edit('L', { status: 'dropped' })], ['deleted', (c) => c.remove('L')]])
  ('a split whose origin was %s meanwhile: the part becomes a line with the status from before', async (_, act) => {
    const s = await sorted(6);
    await act(s.c);
    const L = await s.c.item('L');
    await s.undo(s.p);
    expect(await s.c.item('L')).toEqual(L);
    expect(plainLine((await s.c.item(s.part))!)).toEqual(plainLine({ ...s.L, id: s.part, qty: 2 }));
  });
  it('in any order, also when two purchases used one line', async () => {
    for (const first of [0, 1]) {
      const L = line('L', { qty: 6 }), s = await start(L), ps = await record(s.c, [ex('A'), ex('B', { qty: 4 })]);
      await s.confirm(ps[0]!, { line: L, qty: 2 });
      await s.confirm(ps[1]!, { line: (await s.c.item('L'))!, qty: 4 });
      await s.undo(ps[first]!); await s.undo(ps[1 - first]!);
      expect(brief(await s.c.items())).toEqual(first ? ['in-cart 6'] : ['in-cart 2', 'in-cart 4']);
    }
  });
  it('an equal line that was moved into it stays bought', async () => {
    for (const qty of [6, 2]) {
      const s = await sorted(qty), b = (await s.c.m.addList('B')).id;
      await s.c.m.moveItems(s.main, b, [s.part], { copy: true });
      expect(await s.c.m.moveItems(b, s.main, (await s.c.on(b).items()).map((x) => x.id))).toMatchObject({ combined: 1 });
      await s.undo(s.p);
      expect(brief(await s.c.items())).toEqual(['bought 2 A2', 'in-cart ' + qty]);
    }
  });
});

describe('ignore, put back, remove', () => {
  it('change the purchase only, and only from the state that was shown', async () => {
    const s = await start(line('L')), [p] = await record(s.c, [ex('A')]), id = p!.id, { ignorePurchase, putBackPurchase, removePurchase, countToSort } = s.c.m;
    expect([await putBackPurchase(s.main, id), await countToSort(s.db)]).toEqual([false, 1]);
    expect([await ignorePurchase(s.main, id), await countToSort(s.db), await recordedOn(s.c, [ex('A')], SITE)]).toEqual([true, 0, [s.main]]);
    expect((await s.get(id)).decidedAt).toBeTruthy();
    expect([await ignorePurchase(s.main, id), await removePurchase(s.main, id), await s.undo(p!)]).toEqual([false, false, undefined]);
    expect(await putBackPurchase(s.main, id)).toBe(true);
    expect(await s.get(id)).toEqual(p);
    expect([await removePurchase(s.main, id), await recordedOn(s.c, [ex('A')], SITE), await s.db.purchases.count()]).toEqual([true, [undefined], 0]);
    expect(await s.c.items()).toEqual([line('L')]);
  });
});

describe('what became of a recorded row', () => {
  const states = async (s: Awaited<ReturnType<typeof start>>, ...rows: Extracted[]) => (await s.c.m.recordedRows(rows, SITE)).map((x) => x && [x.list, x.purchase?.state ?? 'order', x.gone, ...x.moved].join(' '));
  const ids = async (c: Computer, list?: ListId) => (list ? c.on(list) : c).items().then((x) => x.map((l) => l.id));
  it('the line was deleted: it can be sorted again, once, and only then', async () => {
    const s = await start(line('L')), [p] = await record(s.c, [ex('A')]), { sortAgain } = s.c.m;
    expect([await states(s, ex('A')), await sortAgain(s.main, p!.id)]).toEqual([['main to-sort 0'], undefined]);
    await s.confirm(p!, separate(2));
    expect([await states(s, ex('A')), await sortAgain(s.main, p!.id), (await s.get(p!.id)).state]).toEqual([['main sorted 0'], undefined, 'sorted']);
    const made = (await s.c.items()).find((x) => x.id !== 'L')!;
    // Another status by hand: the line is still there.
    await s.c.edit(made.id, { status: 'dropped' });
    expect(await states(s, ex('A'))).toEqual(['main sorted 0']);
    await s.c.remove(made.id);
    expect(await states(s, ex('A'))).toEqual(['main sorted 1']);
    // Two popups at once.
    expect(await Promise.all([sortAgain(s.main, p!.id), sortAgain(s.main, p!.id)])).toEqual([{ ids: [], gone: 1, kept: 0 }, undefined]);
    expect([await s.get(p!.id), await s.c.items(), await states(s, ex('A'))]).toEqual([p, [line('L')], ['main to-sort 0']]);
    expect(await s.c.m.recordPurchases(s.main, { ...meta, rows: [ex('A')], ticked: [0] })).toMatchObject({ recorded: 0, already: 1 });
  });
  it('one part of a split is deleted: what stays is taken back, so nothing counts twice', async () => {
    const s = await start(line('L', { qty: 5 })), [p] = await record(s.c, [ex('A', { qty: 3 })]);
    await s.confirm(p!, { line: (await s.c.item('L'))!, qty: 2 }, separate(1, 'X'));
    await s.c.remove((await s.c.items()).find((x) => x.project === 'X')!.id);
    expect([await states(s, ex('A', { qty: 3 })), brief(await s.c.items())]).toEqual([['main sorted 1'], ['bought 2 A2', 'in-cart 3']]);
    expect(await s.c.m.sortAgain(s.main, p!.id)).toMatchObject({ gone: 1, kept: 0 });
    expect([brief(await s.c.items()), (await s.get(p!.id)).state]).toEqual([['in-cart 5'], 'to-sort']);
  });
  it('moved or copied to another list is not gone, and is never sorted a second time', async () => {
    const s = await start(), { moveItems, sortAgain } = s.c.m, b = (await s.c.m.addList('B')).id, [p] = await record(s.c, [ex('A', { qty: 3 })]), row = ex('A', { qty: 3 });
    await s.confirm(p!, separate(1), separate(2, 'X'));
    const [one, two] = (await s.c.items()).sort((x, y) => x.qty - y.qty);
    await moveItems(s.main, b, [one!.id], { copy: true });
    await s.c.remove(one!.id);
    expect(await states(s, row)).toEqual(['main sorted 0 ' + b]);
    await s.c.remove(two!.id);
    // One part is on the other list, where Undo does not reach.
    expect([await states(s, row), await sortAgain(s.main, p!.id), (await s.get(p!.id)).state]).toEqual([['main sorted 1 ' + b], undefined, 'sorted']);
    // Moved back it has another id, and is found by its order number.
    await moveItems(b, s.main, await ids(s.c, b));
    expect(await states(s, row)).toEqual(['main sorted 1']);
    expect([await sortAgain(s.main, p!.id), await s.c.items()]).toEqual([expect.objectContaining({ gone: 1 }), []]);
  });
  it('put on a line of another product that was moved since: not called gone', async () => {
    const other = { ...full('2', { id: 'M' }), status: 'bought' as const }, s = await start(other), b = (await s.c.m.addList('B')).id, [p] = await record(s.c, [ex('A')]);
    await s.confirm(p!, { line: other, qty: 2 });
    await s.c.m.moveItems(s.main, b, ['M']);
    expect(await states(s, ex('A'))).toEqual(['main sorted 0 ' + b]);
  });
  it('the same product twice in an order: only the one whose line is deleted is gone', async () => {
    const s = await start(), rows = [ex('A'), ex('A')];
    await s.c.m.recordPurchases(s.main, { ...meta, rows, ticked: [0, 1] });
    const all = (await s.db.purchases.toArray()).sort((x, y) => x.row - y.row);
    for (const p of all) await s.confirm(p, separate(2));
    for (const i of [0, 1]) {
      const p = await s.get(all[i]!.id);
      await s.c.remove(p.done![0]!.line);
      expect(await states(s, ...rows)).toEqual([0, 1].map((k) => 'main sorted ' + (k === i ? 1 : 0)));
      await s.c.m.sortAgain(s.main, p.id);
      await s.confirm(p, separate(2));
    }
    expect(brief(await s.c.items())).toEqual(['bought 2 A2', 'bought 2 A2']);
  });
  // The ids are random, so which of two equal ones is looked at first is too: a few times each.
  it.each([1, 2, 3, 4, 5, 6])('two equal parts, or two equal rows, and one line is moved: neither is gone (%i)', async () => {
    const s = await start(), b = (await s.c.m.addList('B')).id, rows = [ex('A'), ex('A'), ex('B')];
    await s.c.m.recordPurchases(s.main, { ...meta, rows, ticked: [0, 1, 2] });
    const all = await s.db.purchases.toArray(), [one, two, split] = [all.find((p) => p.orderId === 'A' && !p.row)!, all.find((p) => p.row)!, all.find((p) => p.orderId === 'B')!];
    await s.confirm(one, separate(2));
    await s.confirm(two, separate(2));
    await s.confirm(split, separate(1), separate(1, 'X'));
    const line = async (p: Purchase, i: number) => (await s.get(p.id)).done![i]!.line;
    await s.c.m.moveItems(s.main, b, [await line(two, 0), await line(split, 1)]);
    expect(await states(s, ...rows)).toEqual(['main sorted 0', 'main sorted 0 ' + b, 'main sorted 0 ' + b]);
    expect(await s.c.m.sortAgain(s.main, split.id)).toBeUndefined();
  });
  it('put on a line of another shop: not gone after a move, and Undo finds it when it is back', async () => {
    const other: Item = { ...full('2', { id: 'M', qty: 2 }), site: 'other.test', productKey: 'other.test:2', status: 'in-cart' }, s = await start(other), b = (await s.c.m.addList('B')).id, [p] = await record(s.c, [ex('A')]);
    await s.confirm(p!, { line: other, qty: 2 });
    await s.c.m.moveItems(s.main, b, ['M']);
    expect([await states(s, ex('A')), await s.c.m.sortAgain(s.main, p!.id)]).toEqual([['main sorted 0 ' + b], undefined]);
    await s.c.m.moveItems(b, s.main, await ids(s.c, b));
    expect([await states(s, ex('A')), await s.undo(p!), brief(await s.c.items())]).toEqual([['main sorted 0'], expect.objectContaining({ gone: 0 }), ['in-cart 2']]);
  });
  it('put on a line that is the product of another row of the order, and moved: not gone', async () => {
    const M = full('2', { id: 'M', qty: 2, status: 'in-cart' }), s = await start(M), b = (await s.c.m.addList('B')).id, rows = [ex('A'), ex('A', { productId: '2', name: M.name, variants: M.variants })], [p, q] = await (async () => {
      await s.c.m.recordPurchases(s.main, { ...meta, rows, ticked: [0, 1] });
      return (await s.db.purchases.toArray()).sort((x, y) => x.productId!.localeCompare(y.productId!));
    })();
    await s.confirm(p!, { line: M, qty: 2 });
    await s.confirm(q!, separate(2));
    await s.c.m.moveItems(s.main, b, ['M']);
    expect((await states(s, ...rows))[0]).toBe('main sorted 0 ' + b);
  });
  it('one of two equal parts was moved away and back, the other one is deleted: it can be sorted again', async () => {
    const s = await start(), b = (await s.c.m.addList('B')).id, [p] = await record(s.c, [ex('A')]);
    await s.confirm(p!, separate(1), separate(1, 'X'));
    const [one, two] = (await s.get(p!.id)).done!;
    await s.c.m.moveItems(s.main, b, [one!.line]);
    await s.c.m.moveItems(b, s.main, await ids(s.c, b));
    await s.c.remove(two!.line);
    expect(await states(s, ex('A'))).toEqual(['main sorted 1']);
    expect([await s.c.m.sortAgain(s.main, p!.id), await s.c.items()]).toEqual([expect.objectContaining({ gone: 1 }), []]);
  });
  it('the line of another product of the order was moved away and back: Undo does not take it', async () => {
    const s = await start(), b = (await s.c.m.addList('B')).id, rows = [ex('A'), ex('A', { productId: '2', name: 'Item 2' })];
    await s.c.m.recordPurchases(s.main, { ...meta, rows, ticked: [0, 1] });
    const [p, q] = (await s.db.purchases.toArray()).sort((x, y) => x.productId!.localeCompare(y.productId!));
    await s.confirm(p!, separate(2));
    await s.confirm(q!, separate(2));
    await s.c.m.moveItems(s.main, b, [(await s.get(q!.id)).done![0]!.line]);
    await s.c.m.moveItems(b, s.main, await ids(s.c, b));
    await s.c.remove((await s.get(p!.id)).done![0]!.line);
    expect([await states(s, ...rows), await s.c.m.sortAgain(s.main, p!.id)]).toEqual([['main sorted 1', 'main sorted 0'], expect.objectContaining({ gone: 1 })]);
    expect((await s.c.items()).map((l) => l.productId)).toEqual(['2']);
  });
  it.each(['new', 'became', 'split'])('sorted again, and then Undo of the delete (%s): the line is back, and the purchase is sorted, not both on the list and waiting', async (how) => {
    const s = await start(...(how === 'new' ? [] : [line('L', { qty: how === 'split' ? 5 : 2 })])), [p] = await record(s.c, [ex('A')]);
    await s.confirm(p!, how === 'new' ? separate(2) : { line: (await s.c.item('L'))!, qty: 2 });
    const was = await s.get(p!.id), items = await s.c.items(), by = await s.c.del(was.done![0]!.line);
    expect(await s.c.m.sortAgain(s.main, p!.id)).toMatchObject({ gone: 1 });
    await s.c.m.undoDelete(s.main, by);
    expect([await s.get(p!.id), await s.c.items()]).toEqual([was, items]);
    await s.undo(p!);
    expect(brief(await s.c.items())).toEqual(how === 'new' ? [] : [how === 'split' ? 'in-cart 5' : 'in-cart 2']);
  });
  it('one of two lines is back since the row was drawn: the click does nothing', async () => {
    const s = await start(), [p] = await record(s.c, [ex('A')]);
    await s.confirm(p!, separate(1), separate(1, 'X'));
    const [one, two] = (await s.get(p!.id)).done!, by = await s.c.del(one!.line);
    await s.c.remove(two!.line);
    expect(await states(s, ex('A'))).toEqual(['main sorted 2']);
    await s.c.m.undoDelete(s.main, by);
    expect([await s.c.m.sortAgain(s.main, p!.id, 2), await ids(s.c)]).toEqual([undefined, [one!.line]]);
    expect([await s.c.m.sortAgain(s.main, p!.id, 1), await ids(s.c)]).toEqual([expect.objectContaining({ gone: 1 }), []]);
  });
  it('known only from an order number: nothing to sort again, and deleted it can be recorded', async () => {
    const s = await start(line('L', { status: 'bought', orders: [{ id: 'A', qty: 2 }] }));
    expect(await states(s, ex('A'))).toEqual(['main order 0']);
    await s.c.remove('L');
    expect(await states(s, ex('A'))).toEqual([undefined]);
  });
  it('ignored, and on another list than the one that is shown', async () => {
    const s = await start(), b = (await s.c.m.addList('B')).id, [p] = await record(s.c, [ex('A')], b);
    await s.c.m.ignorePurchase(b, p!.id);
    expect(await states(s, ex('A'))).toEqual([b + ' ignored 0']);
    expect([await s.c.m.sortAgain(b, p!.id), await s.c.m.sortAgain(b, p!.id)]).toEqual([{ ids: [], gone: 0, kept: 0 }, undefined]);
    expect([await s.c.db(b).purchases.toArray(), await s.db.purchases.count()]).toEqual([[p], 0]);
  });
});

describe('a backup is imported while a purchase waits', () => {
  /** Sorted, backed up, and sorted again after its Bought lines were deleted, or undone. */
  async function waiting(items: Item[], parts: (s: Awaited<ReturnType<typeof start>>) => Promise<Part[]>, how: 'again' | 'undo') {
    const s = await start(...items), [p] = await record(s.c, [ex('A')]);
    await s.confirm(p!, ...(await parts(s)));
    const file = JSON.stringify(await s.c.items()), done = (await s.get(p!.id)).done!;
    if (how === 'undo') await s.undo(p!);
    else { for (const d of done) await s.c.remove(d.line); await s.c.m.sortAgain(s.main, p!.id); }
    expect((await s.get(p!.id)).state).toBe('to-sort');
    return { ...s, p: p!, file, done };
  }
  const L = async (s: Awaited<ReturnType<typeof start>>) => (await s.c.item('L'))!;
  type Kind = [Item[], (s: Awaited<ReturnType<typeof start>>) => Promise<Part[]>];
  const kinds: Record<string, Kind> = { new: [[], async () => [separate(2)]], became: [[line('L', { qty: 2 })], async (s) => [{ line: await L(s), qty: 2 }]], split: [[line('L', { qty: 5 })], async (s) => [{ line: await L(s), qty: 2 }]],
    'two lines': [[], async () => [separate(1), separate(1, 'X')]] };
  for (const how of ['again', 'undo'] as const) it.each(Object.keys(kinds))(`(${how}, %s) its Bought line is back, so it waits no more; Undo makes it wait and takes the line back`, async (kind) => {
    const s = await waiting(...kinds[kind]!, how), before = await s.c.items();
    expect(await s.c.m.importItems(s.file)).toMatchObject({ sorted: 1 });
    expect([(await s.get(s.p.id)).state, sum(await s.c.items(), 'bought')]).toEqual(['sorted', 2]);
    expect(await s.c.m.recordedRows([ex('A')], SITE)).toMatchObject([{ gone: 0, moved: [], purchase: { state: 'sorted' } }]);
    await s.undo(s.p);
    // A line that was deleted and came back Bought from the file goes again: the pieces wait as the purchase.
    expect([brief(await s.c.items()), (await s.get(s.p.id)).state]).toEqual([brief(before), 'to-sort']);
  });
  it('only one of its two lines is in the backup: the rest is said to be missing, and nothing counts twice', async () => {
    const s = await waiting([], async () => [separate(1), separate(1, 'X')], 'again');
    await s.c.m.importItems(JSON.stringify([JSON.parse(s.file)[0]]));
    expect(await s.c.m.recordedRows([ex('A')], SITE)).toMatchObject([{ gone: 1, moved: [], purchase: { state: 'sorted' } }]);
    await s.c.m.sortAgain(s.main, s.p.id);
    expect([await s.c.items(), (await s.get(s.p.id)).state]).toEqual([[], 'to-sort']);
  });
  it('imported into another list than the one where it waits: sorted there, and Undo says where the line is', async () => {
    const s = await waiting([], async () => [separate(2)], 'again'), b = (await s.c.m.addList('B')).id;
    expect(await s.c.m.of(b).importItems(s.file)).toMatchObject({ added: 1, sorted: 1 });
    expect(await s.undo(s.p)).toMatchObject({ moved: [b] });
  });
  it('it was put on a line of another shop', async () => {
    const M: Item = { ...full('2', { id: 'M', qty: 2 }), site: 'other.test', productKey: 'other.test:2' };
    for (const how of ['again', 'undo'] as const) {
      const s = await waiting([M], async () => [{ line: M, qty: 2 }], how);
      expect([await s.c.m.importItems(s.file), (await s.get(s.p.id)).state]).toMatchObject([{ sorted: 1 }, 'sorted']);
    }
  });
  it('a Bought line that holds more than the order stays Bought at Undo', async () => {
    const s = await waiting([line('L', { qty: 5, status: 'bought' })], async (s) => [{ line: await L(s), qty: 2 }], 'again');
    await s.c.m.importItems(s.file);
    await s.undo(s.p);
    expect([brief(await s.c.items()), (await s.get(s.p.id)).state]).toEqual([['bought 5'], 'to-sort']);
  });
  it('a line with another order, one that is not Bought, or none at all: it still waits', async () => {
    const s = await start(), [p] = await record(s.c, [ex('A')]), B = line('b', { status: 'bought', orders: [{ id: 'B', qty: 2 }] });
    const r = await s.c.m.importItems(JSON.stringify([B, line('c', { status: 'dropped', orders: [{ id: 'A', qty: 2 }] }), { ...line('d', { status: 'bought' }), orders: undefined }]));
    expect([r.sorted, await s.get(p!.id)]).toEqual([undefined, p]);
  });
  it('the same product twice in the order: only as many as came back are sorted', async () => {
    const s = await start(), rows = [ex('A'), ex('A')];
    await s.c.m.recordPurchases(s.main, { ...meta, rows, ticked: [0, 1] });
    await s.c.m.importItems(JSON.stringify([line('x', { status: 'bought', qty: 2, orders: [{ id: 'A', qty: 2 }] })]));
    expect((await s.db.purchases.toArray()).map((p) => p.state).sort()).toEqual(['sorted', 'to-sort']);
    // The other one: its line is not taken by the first.
    await s.c.m.importItems(JSON.stringify([line('y', { status: 'bought', qty: 2, orders: [{ id: 'A', qty: 2 }] })]));
    expect((await s.db.purchases.toArray()).map((p) => [p.state, p.done![0]!.line]).sort()).toEqual([['sorted', 'x'], ['sorted', 'y']]);
  });
});

describe('lines that sorting made', () => {
  it('with other orders are not joined by a move or a copy', async () => {
    const s = await start(), b = (await s.c.m.addList('B')).id, A = line('a', { status: 'bought', orders: [{ id: 'A', qty: 2 }] });
    expect(sameInfo(A, { ...A })).toBe(true);
    for (const orders of [undefined, [{ id: 'B', qty: 2 }], [{ id: 'A', qty: 1 }], [...A.orders!, ...A.orders!]]) expect(sameInfo(A, { ...A, orders })).toBe(false);
    await s.c.save(A, { ...A, id: 'b', orders: [{ id: 'B', qty: 2 }] });
    for (const copy of [true, false]) for (const id of ['a', 'b']) await s.c.m.moveItems(s.main, b, [id], { copy });
    expect(brief(await s.c.on(b).items())).toEqual(['bought 8 A2,A2', 'bought 8 B2,B2']); // each with its own copy only
  });
  it('are not changed by saving the product again', async () => {
    const s = await start(), [p] = await record(s.c, [ex('A')]);
    await s.confirm(p!, separate(2));
    const [made] = await s.c.items();
    for (const [capturedFrom, status] of [['cart', 'in-cart'], ['item', 'want']] as const) expect((await s.c.m.saveItems([{ ...made!, id: status, capturedFrom, status, orders: undefined }])).duplicates).toEqual([]);
    expect(await s.c.item(made!.id)).toEqual(made);
  });
});

describe('with Notion', () => {
  let notion: NotionSim, ds: string;
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 22, 3, 0, 10), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    notion = new NotionSim();
    ds = notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id;
    vi.stubGlobal('fetch', notion.fetch);
    return () => { vi.useRealTimers(); vi.unstubAllGlobals(); };
  });
  const there = () => notion.rows(ds).map((r) => { const x = notion.show(r).properties; return x.Status.select.name + ' ' + x.Qty.number + ' ' + x.Price.number; }).sort();
  const later = () => vi.setSystemTime(Date.now() + 5 * 60_000);
  async function sorted(qty: number) {
    const L = line('L', { qty }), s = await start();
    await s.c.connect(ds);
    await go((await s.c.save(L))());
    later();
    const [p] = await record(s.c, [ex('A')]);
    await go(s.c.open());
    expect(there()).toEqual(['in-cart ' + qty + ' 100']); // a purchase is never sent
    const sync = async (ids: string[]) => { await go(s.c.m.requestSync({ ids })); };
    return { ...s, L, p: p!, sync, sort: async () => (await s.confirm(p!, { line: (await s.c.item('L'))!, qty: 2 })).ids };
  }
  /** Both sides the same, nothing waits, and it stays so. */
  async function rests(c: Computer, want: string[]) {
    for (let i = 0; i < 3; i++) { later(); await go(c.open()); }
    expect([there(), (await c.items()).map((x) => [x.status, x.qty, x.price].join(' ')).sort(), await c.waiting()]).toEqual([want, want, []]);
  }
  it('another computer moves its line to another list: the order does not come along, so nobody can say that the line is gone', async () => {
    const s = await start(), other = await computer(), dsB = notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id;
    const b = (await s.c.m.addList('B')).id, b2 = (await other.m.addList('B')).id;
    for (const [c, l] of [[s.c, b], [other, b2]] as const) { await c.connect(ds); await c.on(l).connect(dsB); }
    const [p] = await record(s.c, [ex('A')]), { ids } = await s.confirm(p!, separate(2));
    await go(s.c.m.requestSync({ ids }));
    later();
    await go(other.open());
    await other.m.moveItems(other.m.MAIN, b2, ids);
    for (let i = 0; i < 2; i++) for (const [c, l] of [[other, b2], [s.c, b]] as const) { later(); await go(c.open()); await go(c.on(l).open()); }
    expect([await s.c.items(), brief(await s.c.on(b).items())]).toEqual([[], ['bought 2']]);
    const [found] = await s.c.m.recordedRows([ex('A')], SITE);
    expect(found).toMatchObject({ gone: 1, moved: [] });
    for (const text of [stateText(found!, s.main, () => 'A'), stateText(found!, s.main), undoneText({ gone: 1, kept: 0 })]) {
      expect(text).toMatch(/was not found.* another list, it still counts/);
      expect(text).not.toMatch(/no longer|gone/);
    }
  });
  it('a split and its undo arrive, and the line that goes is in the trash', async () => {
    const s = await sorted(6);
    await s.sync(await s.sort());
    await rests(s.c, ['bought 2 80', 'in-cart 4 100']);
    await s.sync((await go(s.undo(s.p)))!.ids);
    await rests(s.c, ['in-cart 6 100']);
  });
  it('someone else deletes the Bought line: it can be sorted again, and the old line does not come back', async () => {
    const s = await sorted(2), look = async () => (await go(s.c.m.recordedRows([ex('A')], SITE)))[0]!;
    await s.sync(await s.sort());
    await rests(s.c, ['bought 2 80']);
    expect((await look()).gone).toBe(0);
    notion.trash(notion.of('L')[0]!.id);
    await rests(s.c, []);
    expect((await look()).gone).toBe(1);
    expect(await go(s.c.m.sortAgain(s.main, s.p.id))).toEqual({ ids: [], gone: 1, kept: 0 });
    await s.sync([]);
    await rests(s.c, []);
    expect((await look()).purchase!.state).toBe('to-sort');
    await s.sync((await go(s.confirm(s.p, separate(2)))).ids);
    await rests(s.c, ['bought 2 80']);
  });
  it('undo before anything was sent', async () => {
    for (const qty of [6, 2]) {
      const s = await sorted(qty);
      await s.sort();
      await s.sync((await go(s.undo(s.p)))!.ids);
      await rests(s.c, ['in-cart ' + qty + ' 100']);
      notion.rows(ds).forEach((r) => notion.trash(r.id));
    }
  });
  it('"bought wins" does not bring an undone line back, also when someone edited the row since', async () => {
    const s = await sorted(2);
    await s.sync(await s.sort());
    await rests(s.c, ['bought 2 80']);
    notion.edit(notion.of('L')[0]!.id, { Notes: cell.text('theirs') });
    await s.c.restart();
    await s.sync((await go(s.c.m.undoPurchase(s.main, s.p.id)))!.ids);
    await rests(s.c, ['in-cart 2 100']);
    expect((await s.c.item('L'))!.notes).toBe('theirs');
  });
  it.each([true, false])('nor when the answer to our own "bought" was lost (saved: %s)', async (after) => {
    const s = await sorted(2);
    let gets = 0; // the look after the lost answer fails too
    notion.failures.push({ method: 'PATCH', path: /^\/pages\//, status: 502, after });
    notion.before = (m, path) => { if (m === 'GET' && path.startsWith('/pages/') && !notion.failures.length && !gets++) notion.failures.push({ method: 'GET', path: /^\/pages\//, status: 403 }); };
    await s.sync(await s.sort());
    expect([gets, there()]).toEqual([1, [after ? 'bought 2 80' : 'in-cart 2 100']]);
    await s.sync((await go(s.undo(s.p)))!.ids);
    await rests(s.c, ['in-cart 2 100']);
  });
  it.each([6, 2])('undo while the "bought" is on its way (a line of %i)', async (qty) => {
    const s = await sorted(qty), ids = await s.sort();
    let undone: Promise<unknown> | undefined;
    notion.before = async (m, path) => { if (m === 'PATCH' && path.startsWith('/pages/') && !undone) await (undone = s.undo(s.p)); };
    await s.sync(ids);
    expect(undone).toBeDefined();
    await rests(s.c, ['in-cart ' + qty + ' 100']);
  });
  it('a split whose origin was bought in Notion meanwhile', async () => {
    const s = await sorted(6);
    await s.sync(await s.sort());
    later();
    notion.edit(notion.of('L')[0]!.id, { Status: cell.select('bought') });
    await go(s.c.open());
    await s.sync((await go(s.undo(s.p)))!.ids);
    await rests(s.c, ['bought 4 100', 'in-cart 2 100']);
  });
});

it('no quantity is lost or doubled, whatever is recorded, sorted and undone', async () => {
  for (let seed = 1; seed <= 12; seed++) {
    let x = seed * 7919;
    const rnd = (n: number) => (x = (x * 48271) % 2147483647) % n, one = <T,>(xs: T[]) => xs[rnd(xs.length)]!;
    const s = await start(line('L', { qty: 6 }), line('M', { qty: 3, status: 'want' }), line('D', { qty: 5, status: 'dropped' }), line('B', { qty: 2, status: 'bought' })), sorted = new Map<string, Purchase>();
    const first = await s.c.items();
    const sum = (items: Item[], f: (x: Item) => unknown = () => true) => +items.filter(f).reduce((n, i) => n + i.qty, 0).toFixed(3);
    /** What the lines must hold together: what was there, and what purchases brought that no line had asked for. */
    const expected = async () => +(sum(first) + (await s.db.purchases.toArray()).flatMap((p) => p.done ?? []).reduce((n, d) => n + (d.how === 'new' ? d.qty : d.how === 'became' ? d.qty - d.was.qty : 0), 0)).toFixed(3);
    for (let step = 0; step < 40; step++) {
      const waiting = await s.db.purchases.where('state').equals('to-sort').toArray(), what = rnd(5);
      if (what === 0 || !waiting.length) await record(s.c, [ex('O' + step, { qty: 1 + rnd(5), price: one([80, 100, null]) })]);
      else if (what < 4) {
        const p = one(waiting), lines = await s.c.items(), parts: Part[] = [];
        for (let left = p.qty; left > 0;) {
          const qty = 1 + rnd(left), l = one([null, ...lines.filter((i) => !parts.some((q) => q.line?.id === i.id))]);
          parts.push(l ? { line: l, qty } : separate(qty));
          left -= qty;
        }
        expect(await s.confirm(p, ...parts)).toMatchObject({ done: [p.id] });
        sorted.set(p.id, p);
      } else if (sorted.size) {
        const p = one([...sorted.values()]);
        expect(await s.undo(p)).toBeDefined();
        sorted.delete(p.id);
      }
      expect(sum(await s.c.items()), 'seed ' + seed + ', step ' + step).toBe(await expected());
    }
    while (sorted.size) { const p = one([...sorted.values()]); await s.undo(p); sorted.delete(p.id); }
    const end = await s.c.items();
    for (const status of ['in-cart', 'want', 'dropped', 'bought']) expect([status, sum(end, (i) => i.status === status)]).toEqual([status, sum(first, (i) => i.status === status)]);
    expect(end.flatMap((i) => i.orders ?? [])).toEqual([]);
    expect(end.every((i) => i.price === 100 && i.priceHistory.length === 2)).toBe(true);
  }
});
