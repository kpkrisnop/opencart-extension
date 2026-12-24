import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListId } from '../src/lib/lists';
import type { Item } from '../src/lib/schema';
import { PROPERTIES } from '../src/sinks/rows';
import { cell, NotionSim, plain } from './notion-sim';
import { computer, go, line, type Computer } from './sync-client';

// Several lists, each with its own Notion database, some with the same key: nothing of one may reach another, and none waits for another.
const K1 = 'test_key_one', K2 = 'test_key_two';
let notion: NotionSim;
const source = () => notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id;
beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 23, 3, 0, 10), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  notion = new NotionSim();
  vi.stubGlobal('fetch', notion.fetch);
  return () => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); };
});
const minutes = (n: number) => vi.setSystemTime(Date.now() + n * 60_000);
const never = () => new Promise<never>(() => {});

/** List A is the first one, B has another key. */
async function two() {
  const [dsA, dsB] = [source(), source()], c = await computer(), b = await c.m.addList('B');
  notion.keys.set(K1, new Set([dsA])).set(K2, new Set([dsB]));
  const A = c.on(), B = c.on(b.id);
  await A.connect(dsA, K1); await B.connect(dsB, K2);
  return { c, A, B, b: b.id, dsA, dsB };
}
const ids = (ds: string) => notion.rows(ds).map((p) => plain(notion.show(p).properties['Item ID'])).sort();

describe('any order of events on several lists', () => {
  // Every text of a list carries its mark, so that a leak shows wherever it is in a request.
  const MARKS = ['zqA', 'zqB', 'zqC', 'zqD'] as const;
  type Mark = (typeof MARKS)[number];
  // Every second run also disconnects, changes keys and databases, and has 1.6.1 connect the first list to the database of B.
  // Every fourth also gives databases that a list has left to other lists.
  it.each(Array.from({ length: 120 }, (_, i) => i + 1))('seed %i', async (seed) => {
    const moves = seed % 2 === 0, shares = seed % 4 === 0;
    let x = seed * 6271;
    const rnd = (n: number) => { x = (x * 1103515245 + 12345) % 2147483648; return Math.floor((x / 2147483648) * n); };
    const c = await computer();
    const [one, two, three] = [source(), source(), source()] as [string, string, string];
    /** The databases a list begins with. */
    const own: Record<Mark, string[]> = { zqA: [one, source()], zqB: [two, source()], zqC: [three, source()], zqD: [] };
    const keys: Record<Mark, Set<string>> = { zqA: new Set([K1]), zqB: new Set([K2]), zqC: new Set([K1]), zqD: new Set() };
    const every = Object.values(own).flat();
    /** What a person agreed to per database: the keys (a request on its way when the key changes still goes out with the old one), the lists whose
     *  content can be in it, and each single text. A text written after its list has left a database must never get there. */
    const may = new Map(every.map((ds) => { const m = MARKS.find((x) => own[x].includes(ds))!; return [ds, { keys: new Set(keys[m]), marks: new Set<Mark>([m]), texts: new Set<string>() }]; }));
    /** The lists whose content can be in this one. */
    const mixed = Object.fromEntries(MARKS.map((m) => [m, new Set<Mark>([m])])) as Record<Mark, Set<Mark>>;
    const user = new Map<string, Mark>([[one, 'zqA'], [two, 'zqB'], [three, 'zqC']]);
    const texts = (o: unknown) => JSON.stringify(o).match(/zq[A-D]-\d+/g) ?? [];
    notion.keys.set(K1, new Set(moves ? every : [one, three])).set(K2, new Set(moves ? every : [two])); // A and C share a key
    const list = { zqA: c.m.MAIN, zqB: (await c.m.addList('B')).id, zqC: (await c.m.addList('C')).id, zqD: (await c.m.addList('D')).id } as Record<Mark, ListId>;
    const where: Partial<Record<Mark, { ds: string; key: string }>> = { zqA: { ds: one, key: K1 }, zqB: { ds: two, key: K2 }, zqC: { ds: three, key: K1 } }; // D has no key
    for (const [m, w] of Object.entries(where)) await c.on(list[m as Mark]).connect(w.ds, w.key);

    const wrong: string[] = [];
    let offline = new Set<string>(), silent = new Set<string>();
    notion.before = (method, path, body, key) => {
      const page = /^\/pages\/([^/?]+)/.exec(path)?.[1], ds = page ? notion.pages.get(page)?.ds : /^\/data_sources\/([^/?]+)/.exec(path)?.[1] ?? body?.parent?.data_source_id;
      const ok = may.get(ds);
      if (ds && !ok?.keys.has(key)) wrong.push(`${method} ${path} with another key`);
      if (body) for (const m of MARKS) if (!ok?.marks.has(m) && JSON.stringify(body).includes(m)) wrong.push(`${m} in ${method} ${path}`);
      if (body) for (const x of texts(body)) if (!ok?.texts.has(x)) wrong.push(`${x} in ${method} ${path}`);
      if (offline.has(key)) throw new TypeError('Failed to fetch');
      if (silent.has(key)) return never();
    };
    const mark = (m: Mark, id: string): Item => line(id, { name: m + ' ' + id, tags: [m + '-tag'], project: m + '-project', notes: m, addedBy: m, priceBy: m, seller: m });
    const made = new Map<string, Mark>(), gone = new Set<string>();
    const asked: Promise<unknown>[] = [];
    /** Chrome stops the worker, with whatever it was waiting for. */
    const restart = async () => {
      asked.length = 0;
      const now = Date.now();
      vi.clearAllTimers(); // which also sets the clock back
      vi.setSystemTime(now);
      await c.restart();
    };
    /** The database each list had last. 'stopped': it was found in that of another one. */
    const last: Record<Mark, string | undefined> = { zqA: one, zqB: two, zqC: three, zqD: undefined }, moved = new Set<Mark>();
    let stopped = false;
    /** As the connector does it. */
    const choose = async (m: Mark, ds: string, key: string) => {
      const L = c.m.of(list[m]);
      const other = MARKS.find((o) => o !== m && where[o]?.ds === ds);
      expect((await c.m.otherUser(list[m], ds))?.id).toBe(other && list[other]);
      if (other) return;
      const n = await L.fromElsewhere(ds), to = may.get(ds)!, here = texts(await c.on(list[m]).items());
      if (ds === last[m] && user.get(ds) === m && !(stopped && m === 'zqA')) expect(n).toBe(0);
      else if (here.some((x) => !to.texts.has(x))) expect(n).toBeGreaterThan(0);
      if (n && rnd(2)) return; // "Do not copy"
      if (ds !== last[m] || user.get(ds) !== m) moved.add(m);
      if (m === 'zqA') stopped = false;
      user.set(ds, m);
      keys[m].add(key);
      to.keys.add(key);
      for (const x of here) to.texts.add(x);
      for (const x of new Set([...to.marks, ...mixed[m]])) { to.marks.add(x); mixed[m].add(x); }
      where[m] = { ds, key };
      last[m] = ds;
      await c.on(list[m]).connect(ds, key);
    };
    let at: Mark = 'zqA';
    for (let step = 0; step < 70; step++) {
      const L = c.on(list[at]), here = (await L.items()).map((i) => i.id), id = here[rnd(here.length)], what = rnd(moves ? 18 : 14), w = where[at];
      if (w) may.get(w.ds)!.texts.add(`${at}-${step}`); // for what is written in this step
      if (what < 3 || !id) {
        const n = `${at}-${step}`;
        made.set(n, at);
        const tell = await L.save(mark(at, n));
        if (rnd(2)) asked.push(tell().catch(() => {}));
      }
      else if (what === 3) { const tell = await L.edit(id, { notes: `${at}-${step}`, tags: [`${at}-${step}`] }); if (rnd(2)) asked.push(tell().catch(() => {})); }
      else if (what === 4) await L.edit(id, { status: 'bought', project: `${at}-${step}` });
      else if (what === 5) { await L.remove(id); gone.add(id); }
      else if (what === 6 || what === 7) { at = MARKS[rnd(4)]!; await c.m.setCurrentList(list[at]); }
      else if (what === 8) { await restart(); expect(await c.m.currentList()).toBe(at === 'zqA' ? 'main' : list[at]); }
      else if (what === 9 && w) { const r = notion.rows(w.ds)[rnd(notion.rows(w.ds).length)]; if (r) { notion.edit(r.id, { Notes: cell.text(at + ' by hand ' + step) }); } }
      else if (what === 10 && w) {
        const status = [400, 429, 500, 503][rnd(4)]!; // 400 and 429 save nothing; after 5xx nobody knows
        notion.failures.push({ key: w.key, method: rnd(2) ? 'PATCH' : 'POST', path: /^\/pages/, status, after: status >= 500 && !!rnd(2), times: 1 });
      }
      else if (what === 11) { offline = new Set(rnd(2) ? [K1] : [K2]); if (!silent.size && rnd(3) === 0) silent = new Set(rnd(2) ? [K1] : [K2]); }
      else if (what === 12) { offline.clear(); if (silent.size) { silent.clear(); await restart(); } } // a request that hangs is given up with its worker
      else if (what >= 14 && silent.size) continue; // the pass that hangs has the old connection; in use its request is given up after a minute
      else if (what === 14 && w) { moved.add(at); await c.m.settleClash(); await c.m.of(list[at]).clearConfig(); delete where[at]; }
      else if (what === 15 || what === 16) { const from = shares && what === 16 ? every : own[at], ds = from[rnd(from.length)]; if (ds) await choose(at, ds, rnd(2) ? K1 : K2); }
      else if (what === 17) {
        if (!where.zqB || rnd(2)) continue;
        if (shares && last.zqA && rnd(2)) { // first B takes the database the first list had last: that one is not its own any more
          await c.m.settleClash();
          await c.m.clearConfig();
          moved.add('zqA');
          delete where.zqA;
          await choose('zqB', last.zqA, K2);
        }
        // What 1.6.1 stores when someone connects the first list there. It asks nothing.
        moved.add('zqA');
        stopped = true;
        delete where.zqA;
        const { ds, key } = where.zqB;
        await c.local.set({ notion: { token: key, dataSourceId: ds, databaseName: 'B' }, ['notionSync:' + ds]: { cols: {}, missing: [], failed: [] } });
        expect((await c.m.otherUser(c.m.MAIN, ds))!.name).toBe('B');
        expect((await c.m.getStop())!.ds).toBe(ds);
      }
      else if ([...keys[at]].some((k) => silent.has(k))) L.open().catch(() => {}); // also a pass still running with an older key hangs
      else if (rnd(4) === 0 && !silent.size) await go(c.m.syncWaiting());
      else await go(L.open());
      if (rnd(3) === 0) minutes(rnd(4));
      if (rnd(4) === 0) await vi.advanceTimersByTimeAsync(rnd(3000));
    }
    offline.clear(); silent.clear(); notion.failures.length = 0;
    await restart();
    for (const m of MARKS) while (!where[m] && own[m].length) await choose(m, [last[m], ...own[m], ...every].find((ds) => ds && !Object.values(where).some((w) => w.ds === ds))!, K1);
    for (let round = 0; round < 3; round++) { minutes(6); for (const m of MARKS) await go(c.on(list[m]).open()); }

    expect(wrong).toEqual([]);
    for (const m of MARKS) {
      const L = c.on(list[m]), items = await L.items(), w = where[m], mine = [...made].filter(([id, of]) => of === m && !gone.has(id)).map(([id]) => id).sort();
      const now = items.map((i) => i.id).sort();
      // A row that was not deleted in an earlier database, because the list was not connected to it, brings its item back.
      if (mixed[m].size > 1) expect(now.filter((id) => !mixed[m].has(made.get(id)!)), m).toEqual([]);
      else if (moved.has(m)) expect([now.filter((id) => made.get(id) !== m), mine.filter((id) => !now.includes(id))], m).toEqual([[], []]);
      else expect(now, m).toEqual(mine);
      for (const other of MARKS) if (!mixed[m].has(other)) expect(JSON.stringify(items)).not.toContain(other);
      if (!w) continue;
      expect(ids(w.ds), m).toEqual(now);
      expect(await L.waiting()).toEqual([]);
      const rows = notion.rows(w.ds).map((p) => notion.show(p));
      for (const it of items) expect(plain(rows.find((r) => plain(r.properties['Item ID']) === it.id)!.properties.Notes)).toBe(it.notes);
    }
  });
});

describe('one list in trouble', () => {
  const trouble: [string, () => void, RegExp | null][] = [
    ['a key that Notion refuses', () => notion.keys.delete(K1), /does not accept the key/],
    ['429 with a long wait', () => { notion.failures.push({ key: K1, method: 'GET', path: /./, status: 429, headers: { 'Retry-After': '600' }, times: 99 }); }, /busy/],
    ['no answer at all', () => { notion.before = (_m, _p, _b, key) => (key === K1 ? never() : undefined); }, null],
  ];
  it.each(trouble)('%s: the other list goes on at once, and only the first one shows it', async (_name, start, says) => {
    const { c, A, B, dsB } = await two();
    start();
    const from = Date.now();
    const a = (await A.save(line('a')))(), b = (await B.save(line('b')))();
    expect(await go(b)).toEqual({ synced: 1, waiting: 0, error: undefined });
    expect(Date.now() - from).toBeLessThan(15_000); // the first one waits for minutes
    expect(ids(dsB)).toEqual(['b']);
    expect((await B.state()).error).toBeUndefined();
    if (says) { expect((await go(a))!.error).toMatch(says); expect((await A.state()).error).toMatch(says); } else void a;
    expect(await A.waiting()).toEqual(['a']);
    expect(c.stored.get('pendingSync')).toEqual(['a']);
  });
  it('the pause between requests is per key: two keys do not wait for each other, lists with one key do', async () => {
    const { A, B, dsA, dsB } = await two();
    await go(Promise.all([A.open(), B.open()]));
    const gaps = (calls: typeof notion.calls) => calls.slice(1).map((x, i) => x.at - calls[i]!.at);
    for (const k of [K1, K2]) expect(Math.min(...gaps(notion.calls.filter((x) => x.key === k)))).toBeGreaterThanOrEqual(340);
    expect(Math.min(...gaps(notion.calls))).toBeLessThan(100);
    notion.keys.get(K1)!.add(dsB);
    await B.connect(dsB, K1);
    await A.connect(dsA, K1);
    notion.calls.length = 0;
    await go(Promise.all([A.open(), B.open()]));
    expect(new Set(notion.calls.map((x) => x.key))).toEqual(new Set([K1]));
    expect(Math.min(...gaps(notion.calls))).toBeGreaterThanOrEqual(340);
  });
});

describe('a list nobody looks at', () => {
  const minute = async (c: Computer, id: ListId) => { minutes(1); await go(c.m.of(id).requestSync({ maxAge: 50_000 })); await vi.advanceTimersByTimeAsync(5_000); };
  it('what was saved to it offline is sent without opening it, also after a restart', async () => {
    const { c, A, b, dsA } = await two();
    notion.offline = true;
    await go((await A.save(line('a')))());
    await c.m.setCurrentList(b);
    await c.restart();
    notion.offline = false;
    for (let i = 0; i < 6; i++) await minute(c, b);
    expect(ids(dsA)).toEqual(['a']);
    expect(await A.waiting()).toEqual([]);
  });
  it('costs nothing while it has nothing to send, and a try every 5 minutes while Notion refuses its key', async () => {
    const { c, A, B, b } = await two();
    await go(A.open()); await go(B.open());
    notion.calls.length = 0;
    for (let i = 0; i < 12; i++) await minute(c, b);
    expect(notion.calls.filter((x) => x.key === K1)).toEqual([]);
    notion.keys.delete(K1);
    await A.save(line('a'));
    for (let i = 0; i < 12; i++) await minute(c, b);
    expect(notion.calls.filter((x) => x.key === K1).length).toBeGreaterThanOrEqual(2);
    expect(notion.calls.filter((x) => x.key === K1).length).toBeLessThanOrEqual(3);
  });
  it('ten of them with changes do not all ask in the same minute', async () => {
    const { c, B, b } = await two();
    await go(B.open());
    const hidden: string[] = [];
    for (let i = 0; i < 10; i++) {
      const l = await c.m.addList('Hidden ' + i), ds = source();
      notion.keys.get(K1)!.add(ds);
      hidden.push(ds);
      await c.on(l.id).connect(ds, K1);
      await c.on(l.id).save(line('h' + i));
    }
    notion.failures.push({ key: K1, method: 'GET', path: /./, status: 401, times: 999 });
    const perMinute: number[] = [];
    for (let i = 0; i < 12; i++) { notion.calls.length = 0; await minute(c, b); perMinute.push(notion.calls.filter((x) => x.key === K1).length); }
    expect(Math.max(...perMinute)).toBe(1); // a refused key is one request
    notion.failures.length = 0;
    for (let i = 0; i < 12; i++) await minute(c, b);
    expect(hidden.map((ds) => ids(ds).length)).toEqual(hidden.map(() => 1));
  });
  it('a hidden list in a long wait does not hold up the next one', async () => {
    const { c, A, B, b, dsB } = await two(), l = await c.m.addList('C'), ds = source();
    notion.keys.get(K2)!.add(ds);
    await go(B.open());
    await A.save(line('a'));
    notion.failures.push({ key: K1, method: 'GET', path: /./, status: 429, headers: { 'Retry-After': '6000' }, times: 99 });
    minutes(6);
    await go(c.m.of(b).requestSync()); // starts A, which now waits
    await c.on(l.id).connect(ds, K2);
    await c.on(l.id).save(line('c'));
    await c.local.set({ ['notionSync:' + ds]: { ...(await c.on(l.id).state()), tried: Date.now() } });
    for (let i = 0; i < 12; i++) await minute(c, b);
    expect([ids(ds), ids(dsB), await A.waiting()]).toEqual([['c'], [], ['a']]);
  });
  it('the alarm looks after new lines without a clear answer in every list', async () => {
    const { c, A, B, dsA, dsB } = await two();
    notion.failures.push({ method: 'POST', path: /^\/pages$/, status: 500, times: 2 }); // not saved, and nobody knows
    await go((await A.save(line('a')))()); await go((await B.save(line('b')))());
    expect([ids(dsA), ids(dsB), [...c.alarms.keys()]]).toEqual([[], [], ['notion']]);
    await c.restart();
    minutes(6);
    await go(c.m.syncWaiting());
    expect([ids(dsA), ids(dsB)]).toEqual([['a'], ['b']]);
  });
});

describe('one Notion database, one list', () => {
  /** What 1.6.1 can do: it knows only the first list, and connects it to the database of the second. */
  async function claimed() {
    const all = await two(), { c, A, B, dsB } = all;
    await go((await A.save(line('a')))()); await go((await B.save(line('b')))());
    await c.local.set({ notion: { token: K2, dataSourceId: dsB, databaseName: 'B in Notion' }, ['notionSync:' + dsB]: { cols: (await B.state()).cols, missing: [], failed: [] } });
    return all;
  }
  it('after 1.6.1 connected the first list to it, that one stops and says why; the other goes on', async () => {
    const { c, A, B, b, dsA, dsB } = await claimed();
    notion.calls.length = 0;
    await A.edit('a', { notes: 'only for A' });
    await A.save(line('a2'));
    await A.remove('a');
    const r = await go(A.open());
    expect(r!.error).toContain('connected to the Notion database of your list "B"');
    expect(r!.error).toContain('Items of the two lists can be mixed.');
    await go(c.m.syncWaiting());
    expect(notion.calls.filter((x) => x.method === 'PATCH' || x.path === '/pages')).toEqual([]);
    notion.edit(notion.of('b')[0]!.id, { Notes: cell.text('from Notion') });
    minutes(1);
    expect(await go((await B.save(line('b2')))())).toMatchObject({ synced: 2, waiting: 0, error: undefined });
    expect(ids(dsB)).toEqual(['b', 'b2']);
    expect((await B.item('b'))!.notes).toBe('from Notion');
    expect((await A.items()).map((i) => i.id)).toEqual(['a2']);
    await c.db(b).items.put((await A.item('a2'))!);
    expect((await go(A.open()))!.error).toContain('1 item is on both lists, so the two are probably mixed.');
    await c.db(b).items.delete('a2');
    // Another database of its own frees it, after a question. Also its old one: what came from B has no row there.
    const own = source();
    notion.keys.get(K1)!.add(own);
    expect([await c.m.fromElsewhere(own), await c.m.fromElsewhere(dsA)]).toEqual([1, 1]);
    await A.connect(own, K1);
    expect((await go(A.open()))!.error).toBeUndefined();
  });
  it.each(['disconnects', 'gets a new key', 'moves to another database', 'is disconnected before anything was synced'])('it stays stopped when the other list %s, and that one comes back to its own', async (what) => {
    const { c, A, B, b, dsB } = await claimed(), other = source(), K3 = 'test_key_three';
    notion.keys.set(K3, new Set([dsB, other]));
    await A.save(line('secretA'));
    if (what !== 'is disconnected before anything was synced') await go(A.open());
    await c.m.settleClash(); // as Disconnect and Connect do
    await c.m.of(b).clearConfig();
    if (what === 'moves to another database') await B.connect(other, K3);
    const again = async () => { minutes(6); await go(A.open()); await go(c.m.of(b).requestSync()); await go(c.m.syncWaiting()); };
    await again();
    await c.restart();
    await again();
    expect(ids(dsB)).toEqual(['b']);
    expect((await go(A.open()))!.error).toContain('your list "B"');
    // The first list is not taken for the owner.
    expect([await c.m.otherUser(b, dsB), await c.m.of(b).fromElsewhere(dsB)]).toEqual([undefined, 0]);
    await B.connect(dsB, K3);
    await again();
    expect([ids(dsB), (await B.state()).error]).toEqual([['b'], undefined]);
    // Connected by 1.6.1 once more: the same.
    await c.local.set({ notion: { token: K2, dataSourceId: dsB, databaseName: 'B in Notion' } });
    await again();
    expect(ids(dsB)).toEqual(['b']);
    expect((await A.items()).map((i) => i.id)).toEqual(['a', 'secretA']);
  });
  it('a database the first list had before the other one took it is not its own: connected there again by 1.6.1, it stops', async () => {
    const { c, A, B, b, dsA } = await two();
    await go((await A.save(line('a')))());
    await c.m.clearConfig();
    await B.connect(dsA, K1);
    await go(B.open());
    await c.local.set({ notion: { token: K1, dataSourceId: dsA, databaseName: 'X' }, ['notionSync:' + dsA]: { cols: {}, missing: [], failed: [] } });
    await go((await A.save(line('secretA')))());
    expect((await go(A.open()))!.error).toContain('your list "B"');
    expect([ids(dsA), (await c.m.getStop())?.list]).toEqual([['a'], b]);
    // Then the other list has gone elsewhere, and 1.6.1 connects it once more: now it is free.
    await B.connect(source(), K2);
    await c.local.set({ notion: { token: K1, dataSourceId: dsA, databaseName: 'X' } });
    await c.m.settleClash();
    expect([(await c.m.getStop())?.ds, (await c.m.getConfig())!.dataSourceId]).toEqual([undefined, dsA]);
  });
  it('a list that was never connected is asked too when another list used the database last', async () => {
    const { c, B, b, dsB } = await two(), D = (await c.m.addList('D')).id;
    await go((await B.save(line('b')))());
    expect(await c.m.of(D).fromElsewhere(dsB)).toBe(0); // it has nothing to copy
    await c.on(D).save(line('d'));
    await c.m.of(b).clearConfig();
    expect([await c.m.of(D).fromElsewhere(dsB), (await c.m.of(D).usedBy(dsB))?.name, await c.m.of(D).fromElsewhere(source())]).toEqual([1, 'B', 1]);
    // One that OpenCart has just made for this list is seen by nobody it does not know about.
    expect([await c.m.of(D).fromElsewhere(), await c.m.of(D).fromElsewhere(source(), true)]).toEqual([0, 0]);
    // Also when that list is with another one now.
    const other = source();
    notion.keys.get(K2)!.add(other);
    await B.connect(other, K2);
    await go(B.open());
    expect([await c.m.of(D).fromElsewhere(dsB), (await c.m.of(D).usedBy(dsB))?.name]).toEqual([1, 'B']);
  });
  it('coming back to a database that another list had meanwhile: what was changed since is asked about', async () => {
    const { c, A, B, dsA } = await two();
    await go((await A.save(line('a1'), line('a2')))());
    await c.m.clearConfig();
    await B.connect(dsA, K1);
    await c.m.of((await c.m.getLists())[1]!.id).clearConfig();
    expect(await c.m.fromElsewhere(dsA)).toBe(0); // it sends nothing
    await A.edit('a1', { notes: 'private' });
    expect(await c.m.fromElsewhere(dsA)).toBe(1);
  });
  it('rows that 1.6.1 made in the wrong database are no reason to skip the question', async () => {
    const { c, A, b, dsA, dsB } = await claimed();
    await c.db(c.m.MAIN).rows.put({ ...(await c.db(c.m.MAIN).rows.get([dsA, 'a']))!, ds: dsB });
    await c.m.settleClash();
    await c.m.of(b).clearConfig();
    expect([await c.m.fromElsewhere(dsB), (await A.items()).length]).toEqual([1, 1]);
  });
  it('given to the first list on purpose after B left it: all of it is asked about, nothing of B is trashed, and B no longer has it', async () => {
    const { c, A, b, dsB } = await claimed();
    await A.save(line('b')); // mixed in
    await A.remove('b'); // while it was connected there
    await c.m.settleClash();
    await c.m.of(b).clearConfig();
    expect(await c.m.fromElsewhere(dsB)).toBe(1);
    await A.connect(dsB, K2);
    await go(A.open());
    expect([ids(dsB), await A.waiting(), (await c.m.otherUser(b, dsB))?.id]).toEqual([['a', 'b'], [], 'main']);
    await c.m.clearConfig();
    await c.on(b).save(line('new'));
    expect(await c.m.of(b).fromElsewhere(dsB)).toBe(1);
  });
  it('what the first list read under 1.6.1 is not taken for read by the other one', async () => {
    const { c, B, dsB } = await claimed();
    notion.edit(notion.of('b')[0]!.id, { Notes: cell.text('meanwhile') });
    minutes(30);
    await c.local.set({ ['notionSync:' + dsB]: { ...(await B.state()), cursor: new Date().toISOString(), listed: Date.now(), tried: Date.now() } });
    await go(c.m.of(c.m.MAIN).requestSync().catch(() => null));
    await c.m.clearConfig();
    await go(c.on((await c.m.getLists())[1]!.id).open());
    expect((await B.item('b'))!.notes).toBe('meanwhile');
  });
  it('knows who uses a database, and the state of another list is no reason to ask', async () => {
    const { c, A, b, dsA, dsB } = await two();
    await go(c.on(b).open());
    await go(A.open());
    expect([(await c.m.otherUser(c.m.MAIN, dsB))?.name, await c.m.otherUser(b, dsB), await c.m.getStop()]).toEqual(['B', undefined, undefined]);
    await A.connect(dsA, K1);
    await c.m.clearConfig();
    c.stored.delete('notionSync:' + dsA);
    c.stored.delete('notionLast');
    await A.save(line('a'));
    expect(await c.m.fromElsewhere(source())).toBe(1); // there are two lists
    await c.on(b).save(line('b'));
    expect(await c.m.of(b).fromElsewhere(dsA)).toBe(1);
  });
});

it('a list that is gone is refused, and its database is not made', async () => {
  const { c } = await two(), gone = 'gone' as ListId;
  await expect(c.m.known(gone)).rejects.toThrow('no longer on this computer');
  await expect(go(c.request(gone, ['x']))).rejects.toThrow('no longer on this computer');
  expect(c.stored.has('pendingSync:gone')).toBe(false);
  expect(await c.databases()).not.toContain('opencart-gone');
});

it('no key in the registry, the answers of the worker or the stored state', async () => {
  const { c, A, B } = await two();
  notion.failures.push({ method: 'POST', path: /^\/pages$/, status: 400, times: 1 });
  const said = [await go((await A.save(line('a')))()), await go((await B.save(line('b')))()), await c.m.getLists()];
  notion.keys.clear();
  notion.token = 'other';
  said.push(await go(A.open()), await go(B.open()));
  const rest = [...c.stored].filter(([k]) => k !== 'notion' && !k.startsWith('notion:'));
  expect(JSON.stringify([said, rest])).not.toMatch(/test_key/);
});
