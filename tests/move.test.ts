import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListId } from '../src/lib/lists';
import { PROPERTIES } from '../src/sinks/rows';
import { cell, NotionSim, plain } from './notion-sim';
import { computer, full, go, stopAt, turns, type Computer } from './sync-client';

// Moving and copying between lists. Whatever stops it, an item is never on none of them, and trying again never makes a second one.
const K1 = 'test_key_one', K2 = 'test_key_two';
let notion: NotionSim;
beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 23, 3, 0, 10), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.stubGlobal('navigator', {}); // a lock of a page that is gone is free again: here with the module
  notion = new NotionSim();
  vi.stubGlobal('fetch', notion.fetch);
  return () => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); };
});
const ids = (ds: string) => notion.rows(ds).map((p) => plain(notion.show(p).properties['Item ID'])).sort();
const minutes = (n: number) => vi.setSystemTime(Date.now() + n * 60_000);
const source = () => notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id;
async function two(connected = true) {
  const c = await computer(), a = c.m.MAIN, b = (await c.m.addList('B')).id, A = c.on(a), B = c.on(b);
  await A.items(); await B.items();
  const [dsA, dsB] = [source(), source()];
  notion.keys.set(K1, new Set([dsA])).set(K2, new Set([dsB]));
  if (connected) { await A.connect(dsA, K1); await B.connect(dsB, K2); }
  return { c, a, b, A, B, dsA, dsB };
}

describe('move and copy', () => {
  it.each([false, true])('everything goes along, with a new id (copy: %s)', async (copy) => {
    const { c, a, b, A, B } = await two(false);
    await A.save(full('1'), full('2'));
    const r = await c.m.moveItems(a, b, ['1', 'gone'], { copy });
    expect([r.done.length, r.combined, r.left]).toEqual([1, 0, []]);
    expect(r.done[0]).not.toBe('1');
    expect(await B.items()).toEqual([{ ...full('1'), id: r.done[0] }]);
    expect((await A.items()).map((i) => i.id)).toEqual(copy ? ['1', '2'] : ['2']);
    expect(await c.m.db.deleted.count()).toBe(0); // not connected: nothing to tell Notion
  });
  it('a second copy finds the first one, and does not double', async () => {
    const { c, a, b, A, B } = await two(false);
    await A.save(full('1'));
    const both = await Promise.all([c.m.moveItems(a, b, ['1'], { copy: true }), c.m.moveItems(a, b, ['1'], { copy: true })]);
    expect(both.map((r) => [r.done.length, r.combined])).toEqual([[1, 0], [1, 1]]);
    expect(await B.items()).toEqual([{ ...full('1'), id: both[0]!.done[0] }]);
  });
  it('two windows that move the same items: one line each', async () => {
    const { c, a, b, A, B } = await two(false);
    await A.save(...Array.from({ length: 120 }, (_, i) => full('i' + i)));
    const ids = (await A.items()).map((i) => i.id);
    const r = await Promise.all([c.m.moveItems(a, b, ids), c.m.moveItems(a, b, ids)]); // the second finds nothing left
    expect([r[0]!.done.length, r[1]!.done.length, (await A.items()).length, (await B.items()).length]).toEqual([120, 0, 0, 120]);
  });
  it('refuses the same list and one that is gone, whose database is not made', async () => {
    const { c, a, A } = await two(false);
    await A.save(full('1'));
    await expect(c.m.moveItems(a, a, ['1'])).rejects.toThrow('same list');
    await expect(c.m.moveItems(a, 'gone' as ListId, ['1'])).rejects.toThrow('no longer on this computer');
    expect([await A.items(), (await c.databases()).filter((n) => n?.includes('gone'))]).toEqual([[full('1')], []]);
  });
  it('lines without a name are not offered as this person\'s on the target', async () => {
    const { c, a, b, A, B } = await two(false);
    const { addedBy: _a, priceBy: _p, ...rest } = full('1'), old = { ...rest, priceHistory: rest.priceHistory.map(({ by: _b, ...p }) => p) };
    await B.save(old);
    expect(await c.m.of(b).countUnnamed()).toBe(1);
    await c.m.moveItems(b, a, ['1']);
    expect([(await A.items()).length, await c.m.countUnnamed()]).toEqual([1, 0]);
  });
});

/** Stops a move when the target is written and the source is not. */
async function cutBetween(c: Computer, a: ListId, b: ListId, ids: string[]) {
  const db = c.db(a) as any, run = db.transaction.bind(db);
  db.transaction = (mode: string, ...x: any[]) => (mode === 'rw' ? new Promise(() => {}) : run(mode, ...x));
  void c.m.moveItems(a, b, ids);
  await turns();
  return () => { db.transaction = run; };
}
describe('cut off', () => {
  const what = ['nothing', 'edit on the source', 'edit on the target', 'deleted on the target'] as const;
  it.each(what)('at any point, then %s, then again: never lost, never doubled', async (then) => {
    const seen = new Set<string>();
    let ended = false;
    for (let n = 0; !ended; n++) {
      const { c, a, b, A, B } = await two();
      await A.save(full('1'), full('2'));
      const back = stopAt(c, n, a, b);
      void c.m.moveItems(a, b, ['1', '2']).then(() => { ended = true; });
      await turns();
      back();
      await c.restart();
      const names = async () => [...(await A.items()), ...(await B.items())].map((i) => i.name);
      const [onA, onB] = [(await A.items()).length, (await B.items()).length];
      seen.add(`${onA}${onB}`);
      expect(new Set(await names()), `stopped at ${n}`).toEqual(new Set(['Item 1', 'Item 2']));
      if (ended) { expect([onA, onB]).toEqual([0, 2]); continue; }
      const first = (await B.items()).find((i) => i.name === 'Item 1');
      minutes(1);
      if (then === 'edit on the source' && onA) await A.edit('1', { notes: 'later' });
      if (then === 'edit on the target' && first) await B.edit(first.id, { notes: 'later' });
      if (then === 'deleted on the target' && first) await B.remove(first.id);
      const r = await c.m.moveItems(a, b, ['1', '2']);
      expect(r.left).toEqual([]);
      const end = await B.items();
      if (onA) {
        expect([await A.items(), end.map((i) => i.name).sort()], `stopped at ${n}`).toEqual([[], ['Item 1', 'Item 2']]);
        const edited = then === 'edit on the source' || (then === 'edit on the target' && first);
        expect(end.find((i) => i.name === 'Item 1')!.notes).toBe(edited ? 'later' : 'mine');
        if (then === 'deleted on the target' && first) expect(end.map((i) => i.id)).not.toContain(first.id);
        expect((await c.m.db.deleted.toArray()).map((d) => d.id).sort()).toEqual(['1', '2']);
      }
      expect(await c.m.underway(a, b, ['1', '2'])).toBe(false);
      expect(n).toBeLessThan(40);
      c.m.closeAll();
    }
    expect([...seen].sort()).toEqual(['02', '20', '22']); // before, between and after the two writes
  });
  it('edited on both lists after it was cut off: said, and nothing is overwritten', async () => {
    const { c, a, b, A, B } = await two();
    await A.save(full('1'));
    const back = await cutBetween(c, a, b, ['1']);
    back();
    await c.restart();
    const [there] = await B.items();
    expect([(await A.items()).length, there!.notes]).toEqual([1, 'mine']);
    await A.edit('1', { notes: 'here' }); await B.edit(there!.id, { notes: 'there' });
    const r = await c.m.moveItems(a, b, ['1']);
    expect([r.done, r.left.length, (await A.items())[0]!.notes, (await B.items()).map((i) => i.notes)]).toEqual([[], 1, 'here', ['there']]);
    await c.m.moveItems(a, b, ['1']); // someone has read it, and moves it again
    expect([await A.items(), (await B.items()).map((i) => i.notes).sort()]).toEqual([[], ['here', 'there']]);
  });
  it('an edit between the two writes goes along', async () => {
    const { c, a, b, A, B } = await two();
    await A.save(full('1'));
    const get = c.local.get;
    let edits = 0;
    // The connection is read after the target is written and before the source is deleted.
    c.local.get = async (k: any) => { if (k === 'notion' && (await B.items()).length && edits < 3) await A.edit('1', { notes: 'edit ' + ++edits }); return get(k); };
    expect((await c.m.moveItems(a, b, ['1'])).done).toHaveLength(1);
    expect([edits, await A.items(), (await B.items()).map((i) => i.notes)]).toEqual([3, [], ['edit 3']]);
  });
});

describe('with both lists in Notion', () => {
  it('the old row goes to the trash, the other database gets a new one, and no id of the old row goes along', async () => {
    const { c, a, b, A, B, dsA, dsB } = await two();
    await go((await A.save(full('1')))());
    const page = notion.rows(dsA)[0]!.id;
    notion.edit(page, { Notes: cell.text('by hand') });
    minutes(2);
    await go(A.open());
    notion.calls.length = 0;
    const r = await c.m.moveItems(a, b, ['1']);
    await go(B.open()); await go(A.open());
    expect([ids(dsA), ids(dsB), notion.pages.get(page)!.in_trash]).toEqual([[], r.done, true]);
    const row = notion.show(notion.rows(dsB)[0]!).properties;
    expect([plain(row.Notes), plain(row['Added By']), plain(row['Price By']), row.Qty.number, row.Status.select.name]).toEqual(['by hand', 'Nid', 'Som · 100', 4, 'in-cart']);
    for (const call of notion.calls) if (call.key === K2) expect(call.path + JSON.stringify(call.body ?? '')).not.toContain(page);
    expect((await B.items())[0]!.priceHistory).toEqual(full('1').priceHistory);
    minutes(6); await go(A.open()); await go(B.open());
    expect([await A.items(), (await B.items()).length, await A.waiting(), await B.waiting()]).toEqual([[], 1, [], []]);
  });
  it('from a first list that has stopped: nothing is deleted in Notion, and a line that is on both lists does not count twice', async () => {
    const { c, a, b, A, B, dsB } = await two();
    await go((await B.save(full('shared')))()); await A.save(full('shared'), full('1'));
    c.stored.set('notion', { token: K2, dataSourceId: dsB, databaseName: 'B' }); // as 1.6.1 leaves it, and nothing has looked yet
    const r = await c.m.moveItems(a, b, ['shared', '1']);
    expect([r.done.length, r.combined, (await B.item('shared'))!.qty, await c.m.db.deleted.count(), !!(await c.m.getStop())]).toEqual([2, 1, 4, 0, true]);
    await go(A.open()); await go(B.open());
    expect(ids(dsB)).toEqual([...r.done].sort());
  });
  it('a list that nobody has open is sent at once, also when others have waited longer', async () => {
    const { c, a, A, dsA } = await two();
    const more = await Promise.all([1, 2, 3].map(async (n) => { const id = (await c.m.addList('L' + n)).id, ds = source(); notion.keys.set('test_key_l' + n, new Set([ds])); await c.on(id).items(); await c.on(id).connect(ds, 'test_key_l' + n); await c.on(id).save(full('w' + n)); return { id, ds }; }));
    await go((await A.save(full('1')))());
    const to = more[2]!, r = await c.m.moveItems(a, to.id, ['1']);
    await go(c.request(to.id, r.done)); // the message of the page
    expect(ids(to.ds)).toEqual([...r.done, 'w3'].sort());
    await go(A.open());
    expect(ids(dsA)).toEqual([]);
  });
  it.each(Array.from({ length: 30 }, (_, i) => i + 1))('moves, edits, syncs and restarts in any order, seed %i', async (seed) => {
    let x = seed * 7919;
    const rnd = (n: number) => { x = (x * 1103515245 + 12345) % 2147483648; return Math.floor((x / 2147483648) * n); };
    const { c, a, b, A, B, dsA, dsB } = await two(), notes = new Map<string, string>(), asked: Promise<unknown>[] = [];
    const wrong: string[] = [];
    notion.before = (method, path, body, key) => {
      const page = /^\/pages\/([^/?]+)/.exec(path)?.[1], ds = page ? notion.pages.get(page)?.ds : /^\/data_sources\/([^/?]+)/.exec(path)?.[1] ?? body?.parent?.data_source_id;
      if (ds && key !== (ds === dsA ? K1 : K2)) wrong.push(`${method} ${path}`);
    };
    for (let step = 0; step < 45; step++) {
      const from = rnd(2) ? a : b, to = from === a ? b : a, L = from === a ? A : B, own = await L.items(), it = own[rnd(own.length)], w = rnd(10);
      if (w < 2 || !it) { const n = 's' + step; notes.set('Item ' + n, 'mine'); const tell = await L.save(full(n)); if (rnd(2)) asked.push(tell().catch(() => {})); }
      else if (w < 4) { notes.set(it.name, 'n' + step); const tell = await L.edit(it.id, { notes: 'n' + step }); if (rnd(2)) asked.push(tell().catch(() => {})); }
      else if (w < 7) {
        const some = own.filter(() => rnd(2)).map((i) => i.id), move = c.m.moveItems(from, to, some);
        if (rnd(2)) asked.push(L.open().catch(() => {}));
        const r = await go(move);
        expect([r.left, r.done.length]).toEqual([[], some.length]);
        // A pass that was under way must not bring them back.
        asked.push((to === a ? A : B).open().catch(() => {}));
      }
      else if (w === 7) { asked.length = 0; const now = Date.now(); vi.clearAllTimers(); vi.setSystemTime(now); await c.restart(); }
      else if (w === 8) { const status = [429, 500][rnd(2)]!; notion.failures.push({ method: rnd(2) ? 'PATCH' : 'POST', path: /^\/pages/, status, after: status === 500 && !!rnd(2), times: 1 }); } // a 429 saves nothing
      else await go(L.open());
      if (rnd(3) === 0) minutes(rnd(4));
      if (rnd(3) === 0) await vi.advanceTimersByTimeAsync(rnd(3000));
    }
    notion.failures.length = 0;
    const now = Date.now(); vi.clearAllTimers(); vi.setSystemTime(now);
    await c.restart();
    for (let i = 0; i < 3; i++) { minutes(6); await go(A.open()); await go(B.open()); }
    expect(wrong).toEqual([]);
    const [onA, onB] = [await A.items(), await B.items()];
    expect(Object.fromEntries([...onA, ...onB].map((i) => [i.name, i.notes]))).toEqual(Object.fromEntries(notes));
    expect(onA.length + onB.length).toBe(notes.size);
    expect([ids(dsA), ids(dsB)]).toEqual([onA.map((i) => i.id).sort(), onB.map((i) => i.id).sort()]);
  });
});

it('an import finds what is on a list by id and as the same product, also here with another id', async () => {
  const { c, a, b, A, B } = await two(false);
  await A.save(full('1')); await B.save(full('1'), full('2'), full('3'));
  const file = JSON.stringify([full('1'), full('2'), full('9'), null, { id: 5 }]), none = { count: 0, on: [], here: 0 };
  expect(await c.m.alsoOn(file, a)).toEqual({ count: 1, on: ['B'], here: 0 });
  expect(await c.m.alsoOn(file, b)).toEqual(none);
  expect(await c.m.alsoOn('no json', a)).toEqual(none);
  // An old backup, after its items were moved: the ids are new.
  const backup = JSON.stringify(await A.items());
  await B.remove('1');
  await c.m.moveItems(a, b, ['1']);
  expect([await c.m.alsoOn(backup, a), await c.m.alsoOn(backup, b)]).toEqual([{ count: 1, on: ['B'], here: 0 }, { count: 1, on: [], here: 1 }]);
  // A line from V1 or Notion can have a key that importing does not make.
  await B.save(full('v', { productKey: 'own' }));
  expect(await c.m.alsoOn(JSON.stringify([full('w', { productId: 'w', productKey: 'own' })]), a)).toEqual({ count: 1, on: ['B'], here: 0 });
  expect(await c.m.alsoOn(JSON.stringify([full('1', { productKey: 'blue', variants: [{ name: null, value: 'Blue' }] })]), a)).toEqual(none); // another variant
});
it('with one list an import asks nothing, as before', async () => {
  const c = await computer();
  await c.save(full('1'));
  expect(await c.m.alsoOn(JSON.stringify([full('other', { productId: '1' })]), c.m.MAIN)).toEqual({ count: 0, on: [], here: 0 });
});

describe('the worker moves', () => {
  const kept = (c: Computer) => [...c.stored].filter(([k]) => k.startsWith('moveOrder:')).map(([, v]) => v as any);
  const settle = async () => { await vi.advanceTimersByTimeAsync(2000); for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
  it('and tells Notion about both lists; an item saved a moment ago does not wait for Notion', async () => {
    const { c, a, b, A, B, dsA, dsB } = await two();
    await go((await A.save(full('1'), full('2')))());
    minutes(1);
    const r = await go(c.m.runOrder({ from: a, to: b, ids: ['1'] }));
    expect([r.moved!.done.length, r.key, kept(c)]).toEqual([1, undefined, []]);
    await go(A.open()); await go(B.open());
    expect([ids(dsA), ids(dsB)]).toEqual([['2'], r.moved!.done]);
    notion.before = () => new Promise(() => {}); // no answer
    minutes(1);
    const at = Date.now();
    expect((await go(c.m.runOrder({ from: a, to: b, ids: ['2'], fresh: true }))).moved!.done).toHaveLength(1);
    expect(Date.now() - at).toBeLessThan(1500);
    expect(await A.items()).toEqual([]);
  });
  it('without an answer from Notion it moves after 5 seconds', async () => {
    const { c, a, b, A } = await two();
    await go((await A.save(full('1')))());
    minutes(1);
    notion.before = () => new Promise(() => {});
    const at = Date.now(), r = await go(c.m.runOrder({ from: a, to: b, ids: ['1'] }));
    expect(r.moved!.done).toHaveLength(1);
    expect(Date.now() - at).toBeGreaterThanOrEqual(5000);
  });
  it('asks the pages after the wait: what is being edited is not moved, and it is said when the window that asked is closed', async () => {
    const { c, a, b, A, B } = await two();
    await A.save(full('1'));
    let asked: any;
    c.outside.page = async (m) => { asked = m; return 'Item 1'; };
    const r = await go(c.m.runOrder({ from: a, to: b, ids: ['1'] }));
    expect([asked, r.moved!.open, (await A.items()).length, await B.items()]).toEqual([{ type: 'unsaved', list: a, ids: ['1'] }, 'Item 1', 1, []]);
    await settle();
    expect(kept(c)[0].said).toEqual({ title: '"Item 1" was not moved to "B"', text: 'You were editing "Item 1". Save or cancel that first. It is still on "My list".' });
    expect(c.outside.badge).toBe('!');
    // Chrome starts again: it is still said, and not tried again.
    c.outside.badge = '';
    await c.restart();
    c.outside.page = async () => undefined;
    await go(c.m.resumeOrders());
    expect([c.outside.badge, (await A.items()).length]).toEqual(['!', 1]);
    await c.local.remove([...c.stored.keys()].filter((k) => k.startsWith('moveOrder:')));
    await c.m.mark();
    expect(c.outside.badge).toBe('');
  });
  it('says nothing more when the window that asked has said it, and otherwise what was changed on both lists', async () => {
    const { c, a, b, A, B } = await two(false);
    for (const said of [true, false]) {
      await A.save(full('1'));
      const back = await cutBetween(c, a, b, ['1']);
      back();
      await c.restart();
      await A.edit('1', { notes: 'here' }); await B.edit((await B.items()).at(-1)!.id, { notes: 'there' });
      const r = await go(c.m.runOrder({ from: a, to: b, ids: ['1'] }));
      expect([r.moved!.done.length, r.moved!.left.length]).toEqual([0, 1]);
      if (said) await c.local.remove(r.key!);
      await settle();
      if (said) expect([kept(c), c.outside.badge]).toEqual([[], '']);
      else expect(kept(c)[0].said).toEqual({ title: '"Item 1" was not moved to "B"', text: 'Changed on both lists after the move was interrupted. Look at "B" before you move it again. It is still on "My list".' });
      await B.remove(...(await B.items()).map((i) => i.id));
    }
  });
  it('a target that is gone: an error, and the item stays', async () => {
    const { c, a, b, A } = await two(false);
    await A.save(full('1'));
    await c.m.forgetList(b);
    const r = await go(c.m.runOrder({ from: a, to: b, ids: ['1'] }));
    expect([r.error, (await A.items()).length]).toEqual(['This list is no longer on this computer.', 1]);
    await settle();
    expect(kept(c)[0].said.text).toContain('It is still on "My list".');
  });
  it('the worker stopped at any point of it: the next start finishes, with one line each', async () => {
    let ended = false;
    for (let n = 1; !ended; n++) {
      const { c, a, b, A, B } = await two();
      await A.save(full('1'), full('2'));
      const back = stopAt(c, n, a, b);
      void c.m.runOrder({ from: a, to: b, ids: ['1', '2'], fresh: true }).then(() => { ended = true; });
      await turns();
      back();
      await c.restart();
      await go(c.m.resumeOrders());
      expect([await A.items(), (await B.items()).map((i) => i.name).sort(), kept(c), c.outside.badge], 'stopped at ' + n).toEqual([[], ['Item 1', 'Item 2'], [], '']);
      c.m.closeAll();
      expect(n).toBeLessThan(80);
    }
  });
  it('a note about a move that was cut off earlier says that the item may be there already', async () => {
    const { c, a, b, A } = await two(false);
    await A.save(full('1'));
    (await cutBetween(c, a, b, ['1']))();
    await c.restart();
    c.outside.page = async () => 'Item 1';
    await go(c.m.runOrder({ from: a, to: b, ids: ['1'] }));
    await settle();
    expect(kept(c)[0].said).toEqual({ title: 'Moving "Item 1" to "B" was not finished', text: 'You were editing "Item 1". Save or cancel that first. It may already be on "B". Look there first. It is still on "My list".' });
  });
  it('"!" goes with the list the note is about', async () => {
    const { c, a, b, B } = await two(false);
    await B.save(full('1'));
    c.stored.set('moveOrder:x', { from: b, to: a, ids: ['1'], said: { title: 't', text: 't' } });
    await c.m.mark();
    expect(c.outside.badge).toBe('!');
    await c.m.forgetList(b);
    await go(c.m.clearRemoved());
    expect([kept(c), c.outside.badge]).toEqual([[], '']);
  });
  it('a copy that was cut off is not made again by itself, because it may be there: a person is told', async () => {
    const { c, a, b, A, B } = await two(false);
    await A.save(full('1'));
    c.stored.set('moveOrder:x', { from: a, to: b, ids: ['1'], copy: true });
    await go(c.m.resumeOrders());
    expect([(await A.items()).length, (await B.items()).length, c.outside.badge, kept(c)[0].said.title]).toEqual([1, 0, '!', 'Copying "Item 1" to "B" was not finished']);
    expect(kept(c)[0].said.text).toBe('Chrome stopped OpenCart meanwhile. It may already be on "B". Look there first.');
    // It goes with its list.
    c.stored.set('moveOrder:y', { from: 'gone', to: b, ids: ['1'], said: { title: 't', text: 't' } });
    await c.m.mark();
    expect(kept(c)).toHaveLength(1);
  });
});
