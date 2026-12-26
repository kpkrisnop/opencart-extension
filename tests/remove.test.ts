import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyExtracted } from '../src/lib/extracted';
import type { ListId } from '../src/lib/lists';
import { PROPERTIES } from '../src/sinks/rows';
import { NotionSim, plain } from './notion-sim';
import { computer, go, line, type Computer } from './sync-client';

// "Remove from this computer": nothing of the list stays or comes back here, and Notion and the other lists keep everything.
const K1 = 'test_key_one', K2 = 'test_key_two';
let notion: NotionSim;
beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 23, 3, 0, 10), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.stubGlobal('navigator', {}); // locks end with the page
  vi.spyOn(console, 'warn').mockImplementation(() => {}); // Dexie says that a database is being deleted
  notion = new NotionSim();
  vi.stubGlobal('fetch', notion.fetch);
  return () => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); };
});
const source = () => notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id;
const ids = (ds: string) => notion.rows(ds).map((p) => plain(notion.show(p).properties['Item ID'])).sort();
const turn = async (n = 40) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
/** The first list with one item and B with three, all in Notion. */
async function two(keyB = K2) {
  const c = await computer(), a = c.m.MAIN, b = (await c.m.addList('B')).id, A = c.on(a), B = c.on(b);
  const [dsA, dsB] = [source(), source()];
  notion.keys.set(K1, new Set(keyB === K1 ? [dsA, dsB] : [dsA])).set(K2, new Set([dsB]));
  await A.items(); await B.items();
  await A.connect(dsA, K1); await B.connect(dsB, keyB);
  await go((await A.save(line('a1')))());
  await go((await B.save(line('b1', { tags: ['zz'] }), line('b2'), line('b3')))());
  return { c, a, b, A, B, dsA, dsB };
}
const remove = async (c: Computer, b: ListId) => go(c.m.removeList(b, await c.m.whatGoes(b)));
/** Everything here that is about this list. */
async function traces(c: Computer, b: ListId, ds: string) {
  return [...[...c.stored].filter(([k, v]) => k !== 'removedLists' && (k.includes(b) || k.includes(ds) || JSON.stringify(v).includes(b))).map(([k]) => k), ...(await c.databases()).filter((n) => n!.includes(b))];
}

describe('removing a list', () => {
  it('takes its items, key, queue, colours and all it remembers, and nothing else', async () => {
    const { c, a, b, A, B, dsA, dsB } = await two(K1);
    await c.m.of(b).importItems(JSON.stringify([line('b4')])); await go(B.open());
    await B.edit('b1', { notes: 'x' }); await c.m.setCurrentList(b);
    c.stored.set('notionCreating:' + dsB + ':b9', { at: 'x', keys: {} });
    c.stored.set(`moving:${a}>${b}`, {}); c.stored.set(`moving:${b}>${a}`, {});
    expect((await traces(c, b, dsB)).sort()).toEqual(expect.arrayContaining(['imported:' + b, 'lists', 'notion:' + b, 'notionColors:' + b, 'notionLast:' + b, 'notionSync:' + dsB, 'opencart-' + b, 'pendingSync:' + b]));
    const before = [ids(dsA), ids(dsB)], mine = [await A.items(), c.stored.get('notion'), c.stored.get('notionSync:' + dsA), c.stored.get('notionColors')];
    expect(await c.m.whatGoes(b)).toEqual({ items: 4, toSort: 0, waiting: 1, shared: true });
    notion.calls.length = 0;
    expect(await remove(c, b)).toBe(true);
    expect(await traces(c, b, dsB)).toEqual([]);
    expect([notion.calls, ids(dsA), ids(dsB)]).toEqual([[], ...before]);
    expect([await A.items(), c.stored.get('notion'), c.stored.get('notionSync:' + dsA), c.stored.get('notionColors')]).toEqual(mine);
    expect([c.stored.get('currentList'), (await c.m.getLists()).map((l) => l.id)]).toEqual([a, [a]]);
    await go((await A.edit('a1', { notes: 'still' }))()); // the same key, its own copy
    expect(await A.waiting()).toEqual([]);
  });
  it('is refused for the first list, for one that is gone, and when more would go than was said', async () => {
    const { c, a, b, A, B, dsB } = await two();
    await expect(remove(c, a)).rejects.toThrow('The first list cannot be removed.');
    const told = await c.m.whatGoes(b);
    await B.save(line('b4'));
    expect(await go(c.m.removeList(b, told))).toBe(false);
    await B.remove('b4'); await go(B.open());
    await B.edit('b1', { notes: 'not sent' });
    expect(await go(c.m.removeList(b, told))).toBe(false);
    await go(B.open());
    await c.m.of(b).clearConfig();
    expect(await go(c.m.removeList(b, told))).toBe(false); // it said that Notion has them
    expect([(await B.items()).length, (await A.items()).length, ids(dsB).length]).toEqual([3, 1, 3]);
    expect(await remove(c, b)).toBe(true);
    await expect(go(c.m.removeList(b, told))).rejects.toThrow('no longer on this computer');
  });
  it('counts the purchases still to sort, and takes all of them', async () => {
    const { c, a, b, dsB } = await two(), row = (orderId: string) => ({ ...emptyExtracted(), name: 'Lamp', productId: '1', qty: 1, orderId });
    const record = (list: ListId, ...orders: string[]) => go(c.m.recordPurchases(list, { site: 's.test', rows: orders.map(row), ticked: orders.map((_, i) => i), adapterVersion: 'x', recordedBy: 'Som' }));
    await record(a, 'M'); await record(b, 'A', 'B');
    await c.m.ignorePurchase(b, (await c.db(b).purchases.toArray())[0]!.id);
    const told = await c.m.whatGoes(b);
    expect(told).toEqual({ items: 3, toSort: 1, waiting: 0, shared: true });
    await record(b, 'C');
    expect(await go(c.m.removeList(b, told))).toBe(false);
    expect(await remove(c, b)).toBe(true);
    expect([await traces(c, b, dsB), await c.db(a).purchases.count(), (await c.m.recordedRows(['A', 'M'].map(row), 's.test')).map((x) => x?.list)]).toEqual([[], 1, [undefined, a]]);
    await expect(record(b, 'D')).rejects.toThrow('no longer on this computer');
  });
  it('nothing makes it again: a sync, a save, a key, a database, an import, a move, or a page that opens its database', async () => {
    const { c, a, b, A, dsB } = await two(), own = c.m.of(b);
    await remove(c, b);
    const gone = 'no longer on this computer';
    await expect(c.request(b, ['b1'])).rejects.toThrow(gone);
    await expect(own.setConfig({ token: K2 })).rejects.toThrow(gone);
    await expect(own.setDatabase({ token: K2, dataSourceId: dsB })).rejects.toThrow(gone);
    await expect(own.startOver(dsB)).rejects.toThrow(gone);
    await expect(c.m.setCurrentList(b)).rejects.toThrow(gone);
    await expect(c.m.moveItems(a, b, ['a1'])).rejects.toThrow(gone);
    await expect(own.importItems(JSON.stringify([line('x')]))).rejects.toThrow();
    await expect(own.saveItems([line('x')])).rejects.toThrow();
    const late = new c.m.OpenCartDB('opencart-' + b); // another page, which knew the list a moment ago
    await expect(late.items.put(line('x'))).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(10); await turn();
    await expect(late.items.count()).rejects.toThrow();
    await go(A.open());
    expect([await traces(c, b, dsB), (await A.items()).length]).toEqual([[], 1]);
  });
  it('another window has its database open: it lets go, and does not make it again', async () => {
    const { c, b, dsB } = await two(), other = new c.m.OpenCartDB('opencart-' + b);
    expect(await other.items.count()).toBe(3);
    await remove(c, b);
    await expect(other.items.count()).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(10); await turn();
    expect(await traces(c, b, dsB)).toEqual([]);
  });
  it('with a pass under way, at each of its requests', async () => {
    for (let n = 1; ; n++) {
      const { c, b, B, dsA, dsB } = await two();
      await B.edit('b1', { notes: 'x' }); await B.save(line('b5')); await B.remove('b2');
      let calls = 0, free = () => {}, removing: Promise<unknown> | undefined;
      const told = await c.m.whatGoes(b), hold = async () => {
        if (++calls !== n) return;
        removing = c.m.removeList(b, told);
        await new Promise<void>((r) => { free = r; });
      };
      if (n % 2) notion.before = hold; else notion.after = hold;
      const pass = B.open().catch(() => {});
      void pass;
      for (let i = 0; i < 60 && !removing; i++) { await vi.advanceTimersByTimeAsync(200); }
      if (!removing) { expect(n).toBeGreaterThan(8); break; }
      await turn(); free();
      expect(await go(removing), 'request ' + n).toBe(true);
      await go(pass); await vi.advanceTimersByTimeAsync(100); await turn(); // it ends by itself, and nobody cleans up after it
      notion.before = notion.after = undefined as any;
      expect(await traces(c, b, dsB), 'request ' + n).toEqual([]);
      expect([ids(dsA), ids(dsB).includes('b1'), ids(dsB).includes('b3')]).toEqual([['a1'], true, true]);
      c.m.closeAll();
    }
  });
  it('with a pass under way, between its requests: it writes nothing after the end', async () => {
    const told = { items: 3, toSort: 0, waiting: 9, shared: true };
    for (let wait = 0; wait < 90; wait++) {
      const { c, b, B, dsB } = await two();
      await B.edit('b1', { notes: 'x' });
      // Storage that answers slowly gives the pass a place to be cut in two.
      const set = c.local.set; let n = 0;
      c.local.set = async (o: any) => { if (Object.keys(o)[0]!.startsWith('notionSync:') && n++ % 2 === 0) await turn(30); return set(o); };
      const pass = B.open().catch(() => {});
      await turn(wait % 30); await vi.advanceTimersByTimeAsync(Math.floor(wait / 30) * 340);
      expect(await go(c.m.removeList(b, told))).toBe(true);
      await go(pass); await vi.advanceTimersByTimeAsync(100); await turn(60);
      expect(await traces(c, b, dsB), 'after ' + wait).toEqual([]);
      c.m.closeAll();
    }
  }, 30_000);
  it('a request that gets no answer does not hold up the page, and the alarm is set for the rest', async () => {
    const { c, b, B, dsB } = await two();
    let free = () => {};
    notion.before = () => new Promise<void>((r) => { free = r; });
    const pass = B.open().catch(() => {});
    await vi.advanceTimersByTimeAsync(500);
    expect(await remove(c, b)).toBe(true);
    expect([c.stored.has('notion:' + b), (await c.m.getLists()).length, c.alarms.has('removed')]).toEqual([false, 1, true]); // the key is gone at once
    await c.restart(); // Chrome stops the worker, and the alarm starts it
    free(); notion.before = undefined as any; void pass;
    await go(c.m.clearRemoved());
    expect(await traces(c, b, dsB)).toEqual([]);
  });
  it('the worker stopped at any point: all of it is there, or it is gone after the next start', async () => {
    const ends = new Set<string>();
    for (let n = 0; n < 60; n++) {
      const { c, b, B, dsB } = await two(), told = await c.m.whatGoes(b);
      const real = { get: c.local.get, set: c.local.set, remove: c.local.remove };
      let calls = 0, ended = false;
      for (const k of ['get', 'set', 'remove'] as const) (c.local as any)[k] = (x: any) => (++calls > n ? new Promise(() => {}) : (real[k] as any)(x));
      void c.m.removeList(b, told).then(() => { ended = true; }, () => {});
      await turn(120);
      Object.assign(c.local, real);
      await c.restart();
      await go(c.m.clearRemoved()); // as the worker does
      const there = (await c.m.getLists()).some((l) => l.id === b);
      if (there) expect([(await B.items()).length, (c.stored.get('notion:' + b) as any).token], 'stopped at ' + n).toEqual([3, K2]);
      else expect(await traces(c, b, dsB), 'stopped at ' + n).toEqual([]);
      ends.add(there ? 'there' : ended ? 'ended' : 'cut off');
      c.m.closeAll();
      if (ended) break;
    }
    expect([...ends]).toEqual(['there', 'cut off', 'ended']);
  });
  it('a move into it at the same moment: the item goes along only if that was said, and else stays where it was', async () => {
    const ends = new Set<string>();
    for (let wait = 0; wait < 40; wait += 2) {
      const { c, a, b, A, B } = await two(), told = await c.m.whatGoes(b);
      const move = c.m.moveItems(a, b, ['a1']).then((r) => r.done.length, (e: Error) => e.message);
      await turn(wait);
      const r = [await go(c.m.removeList(b, told)), await go(move)], left = (await A.items()).length;
      if (r[0]) expect([r[1], left]).toEqual(['This list is no longer on this computer.', 1]);
      else expect([r[1], left, (await B.items()).length]).toEqual([1, 0, 4]);
      ends.add(String(r[0]));
      c.m.closeAll();
    }
    expect(ends.size).toBe(2);
  });
  it('an item that arrives between the count and the end of the list is not lost', async () => {
    const { c, a, b, A } = await two(), set = c.local.set;
    let move: Promise<unknown> | undefined;
    c.local.set = async (o: any) => {
      if ('removedLists' in o && !move) { move = c.m.moveItems(a, b, ['a1']).then((r) => r.done.length, (e: Error) => e.message); await turn(60); }
      return set(o);
    };
    expect(await remove(c, b)).toBe(true);
    expect([await go(move!), (await A.items()).length]).toEqual(['This list is no longer on this computer.', 1]);
  });
  it('without Notion too it is asked again when there are more items than was said', async () => {
    const { c, b, B } = await two();
    await c.m.of(b).clearConfig();
    const told = await c.m.whatGoes(b);
    await B.save(line('b4'));
    expect([told.waiting, await go(c.m.removeList(b, told)), (await B.items()).length]).toEqual([0, false, 4]);
  });
  it('a change that is sent at the same moment leaves nothing in the queue', async () => {
    for (let wait = 0; wait < 40; wait++) {
      const { c, b, dsB } = await two(), removing = remove(c, b);
      await turn(wait);
      const asked = c.request(b, ['b1']).catch(() => {});
      await go(removing); await go(asked); await vi.advanceTimersByTimeAsync(100); await turn();
      expect(await traces(c, b, dsB), 'after ' + wait).toEqual([]);
      c.m.closeAll();
    }
  });
  it('cut off, and the database connected to another list before the rest is deleted: what that one remembers stays', async () => {
    const { c, b, dsB } = await two();
    await c.m.forgetList(b); // and there the worker stopped
    await c.restart();
    const n = (await c.m.addList('New')).id;
    await c.on(n).items(); await c.on(n).connect(dsB, K2);
    // The last write of a pass of the removed list came after that.
    c.stored.set('notionSync:' + dsB, { cols: {}, missing: [], failed: [], list: b }); c.stored.set(`notionCreating:${dsB}:n1`, { at: 'x', keys: {} });
    await go(c.m.clearRemoved());
    expect([c.stored.has('notionSync:' + dsB), c.stored.has(`notionCreating:${dsB}:n1`), c.stored.has('notion:' + b), (await c.databases()).includes('opencart-' + b)]).toEqual([true, true, false, false]);
  });
  it('its Notion database can belong to another list later: that one gets every row, and nothing old is done to them', async () => {
    const { c, b, B, dsB } = await two();
    await B.remove('b2'); await B.edit('b1', { notes: 'never sent' });
    await remove(c, b);
    const n = (await c.m.addList('New')).id, New = c.on(n);
    expect(await c.m.of(n).fromElsewhere(dsB)).toBe(0);
    await New.connect(dsB, K2); await go(New.open());
    expect([(await New.items()).map((i) => [i.id, i.notes]), ids(dsB)]).toEqual([[['b1', ''], ['b2', ''], ['b3', '']], ['b1', 'b2', 'b3']]);
    const state = structuredClone(c.stored.get('notionSync:' + dsB));
    await c.restart(); await go(c.m.clearRemoved()); // each start looks again
    expect([c.stored.get('notionSync:' + dsB), (await New.items()).length]).toEqual([state, 3]);
  });
  it('a database that is not known here is left alone: only removed lists are deleted', async () => {
    const { c, b } = await two();
    await c.db('strange1' as ListId).items.put(line('s'));
    c.stored.delete('lists'); // lost, not removed
    await c.restart(); await go(c.m.clearRemoved());
    expect((await c.databases()).sort()).toEqual(['opencart', 'opencart-' + b, 'opencart-strange1'].sort());
  });
});
