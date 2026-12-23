import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PROPERTIES } from '../src/sinks/rows';
import { cell, NotionSim } from './notion-sim';
import { computer, line, type Computer } from './sync-client';
import { problems } from '../src/ui/sync'; // after sync-client, which brings the database

// A change whose answer is late, lost or refused: saved or not, with someone else's change around it, and with the worker stopped.
vi.mock('../src/ui/sync.css', () => ({}));

/** What happens to one request. An aborted request is still handled, as on a real server. */
interface Fate { /** ms before Notion does the work */ pre?: number; saved?: boolean; /** what others do right after */ then?: () => unknown; /** the answer; none: it never comes */ answer?: 'ok' | number; /** ms before it comes */ post?: number }
let notion: NotionSim, ds: string, fate: { match: (method: string, path: string) => boolean; f: Fate } | undefined;
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const never = new Promise<never>(() => {});
beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 21, 3, 0, 10), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  notion = new NotionSim(); fate = undefined;
  ds = notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id;
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => { const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal; });
  vi.stubGlobal('fetch', async (url: string, init: any) => {
    const hit = fate?.match(init.method, url.replace('https://api.notion.com/v1', '')) ? fate.f : undefined;
    if (!hit) return notion.fetch(url, init);
    fate = undefined; // one request only
    const work = (async () => {
      if (hit.pre) await wait(hit.pre);
      const r = hit.saved === false ? undefined : await notion.fetch(url, init);
      await hit.then?.();
      if (hit.post) await wait(hit.post);
      if (hit.answer === 'ok') return r!;
      return hit.answer ? new Response('{}', { status: hit.answer, headers: { 'Retry-After': '20' } }) : never;
    })();
    return Promise.race([work, new Promise<Response>((_, no) => init.signal.addEventListener('abort', () => no(new Error('timed out'))))]);
  });
  return () => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); };
});
const UPDATE = (m: string, p: string) => m === 'PATCH' && p.startsWith('/pages/');
const CREATE = (m: string, p: string) => m === 'POST' && p === '/pages';
/** Fake time together with the real work of the database. */
async function run<T>(p: Promise<T>): Promise<T> {
  let done = false;
  p.then(() => { done = true; }, () => { done = true; });
  for (let i = 0; i < 40_000 && !done; i++) { for (let k = 0; k < 4; k++) await new Promise((r) => setImmediate(r)); await vi.advanceTimersByTimeAsync(50); }
  expect(done).toBe(true);
  return p;
}
const minutes = (n: number) => vi.setSystemTime(Date.now() + n * 60_000);
const row = () => notion.of('1')[0]!;
const status = () => row().properties.Status.select?.name;
const other = (cells: Record<string, any>) => () => notion.edit(row().id, cells);
const buys = other({ Status: cell.select('bought') });
async function one(o = {}): Promise<Computer> {
  const a = await computer();
  await a.connect(ds);
  await run((await a.save(line('1', o)))());
  minutes(5);
  return a;
}
/** Chrome stops the worker while this request is under way. */
async function stopped(a: Computer, match: (m: string, p: string) => boolean, f: Fate, start: () => Promise<unknown>) {
  let reached = () => {};
  const at = new Promise<void>((r) => { reached = r; });
  fate = { match, f: { ...f, then: async () => { await f.then?.(); reached(); } } };
  void start().catch(() => {});
  await run(at);
  await a.restart();
}
/** Everything agrees: one row, and this computer and a new one show it. */
async function settled(a: Computer) {
  await run(a.open());
  expect(notion.of('1')).toHaveLength(1);
  expect(await a.waiting()).toEqual([]);
  expect((await a.state()).error).toBeUndefined();
  const b = await computer();
  await b.connect(ds);
  await run(b.open());
  const [x, y] = [await a.item('1'), await b.item('1')];
  expect([y!.status, y!.qty, y!.notes]).toEqual([x!.status, x!.qty, x!.notes]);
  return x!;
}

const LOST: [string, Fate][] = [
  ['saved, answered after 40 s', { answer: 'ok', post: 40_000 }], ['saved, answered after 65 s', { answer: 'ok', post: 65_000 }], ['saved, never answered', {}], ['saved, 502', { answer: 502 }], ['saved, 503 at once', { answer: 503 }],
  ['not saved, never answered', { saved: false }], ['not saved, 502', { saved: false, answer: 502 }],
];
const REFUSED: [string, Fate][] = [['refused, 429', { saved: false, answer: 429 }], ['refused, 409', { saved: false, answer: 409 }], ['refused, 529', { saved: false, answer: 529 }]];

describe.each([...LOST, ...REFUSED])('a changed line: %s', (_, f) => {
  const send = async (a: Computer, change: object, then?: () => unknown) => { fate = { match: UPDATE, f: { ...f, then } }; await run((await a.edit('1', change))()); expect(fate).toBeUndefined(); };
  it('arrives, in the same pass', async () => {
    const a = await one();
    await send(a, { qty: 4 });
    expect(row().properties.Qty.number).toBe(4);
    expect(await settled(a)).toMatchObject({ qty: 4 });
  });
  it.each([['want', 'in-cart'], ['in-cart', 'want'], ['want', 'dropped']] as const)('%s to %s does not undo a "bought" made meanwhile', async (from, to) => {
    const a = await one({ status: from });
    await send(a, { status: to }, buys);
    expect(status()).toBe('bought');
    expect(await settled(a)).toMatchObject({ status: 'bought' });
  });
  it('"bought" sent from here is not undone by an old "in cart" made meanwhile', async () => {
    const a = await one();
    await send(a, { status: 'bought' }, other({ Status: cell.select('in-cart') }));
    expect(await settled(a)).toMatchObject({ status: f.post === 40_000 ? 'in-cart' : 'bought' }); // with an answer in time it is known that "in cart" came later
  });
  it.each(['bought', 'dropped'] as const)('sent "%s" while someone else sets the other of the two: "bought" stays', async (to) => {
    const a = await one({ status: 'want' });
    await send(a, { status: to }, other({ Status: cell.select(to === 'bought' ? 'dropped' : 'bought') }));
    expect(await settled(a)).toMatchObject({ status: to === 'bought' && f.post === 40_000 ? 'dropped' : 'bought' }); // as above
  });
  it('a later value of someone else stays, and so do changes to other fields', async () => {
    const a = await one();
    await send(a, { qty: 4, project: 'Mine' }, other({ Qty: cell.number(9), Notes: cell.text('theirs') }));
    expect(await settled(a)).toMatchObject({ qty: 9, notes: 'theirs', project: 'Mine' });
  });
  it('what is typed here meanwhile stays, also when it is the old value again', async () => {
    const a = await one({ qty: 1, notes: '' });
    await send(a, { qty: 4, notes: 'x' }, () => a.edit('1', { qty: 1, notes: 'y' }));
    expect(await settled(a)).toMatchObject({ qty: 1, notes: 'y' });
  });
});

describe.each([['saved', {}], ['not saved', { saved: false }]] as [string, Fate][])('the worker is stopped during a change: %s', (_, f) => {
  it.each(['want', 'in-cart'] as const)('"bought" made afterwards stays (sent: %s)', async (to) => {
    const a = await one({ status: to === 'want' ? 'in-cart' : 'want' });
    await stopped(a, UPDATE, f, await a.edit('1', { status: to }));
    buys();
    expect(await settled(a)).toMatchObject({ status: 'bought' });
  });
  it('without another change it arrives; taken back here, the old value returns', async () => {
    const a = await one();
    await stopped(a, UPDATE, f, await a.edit('1', { qty: 4 }));
    expect(await settled(a)).toMatchObject({ qty: 4 });
    minutes(5);
    await stopped(a, UPDATE, f, await a.edit('1', { qty: 6 }));
    await a.edit('1', { qty: 4 });
    expect(await settled(a)).toMatchObject({ qty: 4 });
  });
});
it('a change taken back does not count as an edit forever', async () => {
  const a = await one();
  await stopped(a, UPDATE, { saved: false }, await a.edit('1', { qty: 4 }));
  await a.edit('1', { qty: 1 });
  await run(a.open());
  minutes(60);
  other({ Qty: cell.number(4) })();
  expect(await settled(a)).toMatchObject({ qty: 4 });
});

describe.each(['bought', 'dropped'] as const)('"%s" set here, never sent, and taken back', (done) => {
  it('stays when someone else sets it within 5 minutes', async () => {
    const a = await one({ status: 'want' });
    await stopped(a, UPDATE, { saved: false }, await a.edit('1', { status: done }));
    await a.edit('1', { status: 'want' });
    other({ Status: cell.select(done) })();
    expect(await settled(a)).toMatchObject({ status: done });
    expect(status()).toBe(done);
  });
  it('stays also after another edit here, later', async () => {
    const a = await one({ status: 'want' });
    await stopped(a, UPDATE, { saved: false }, await a.edit('1', { status: done }));
    await a.edit('1', { status: 'want' });
    await run(a.open());
    minutes(30);
    await run((await a.edit('1', { notes: 'x' }))());
    other({ Status: cell.select(done) })();
    expect(await settled(a)).toMatchObject({ status: done, notes: 'x' });
  });
  it('stays when it was replaced here by another open status', async () => {
    const a = await one({ status: 'in-cart' });
    await stopped(a, UPDATE, { saved: false }, await a.edit('1', { status: done }));
    await a.edit('1', { status: 'want' });
    other({ Status: cell.select(done) })();
    expect(await settled(a)).toMatchObject({ status: done });
  });
});
it.each(['want', 'dropped'] as const)('changed from "bought" to "%s" here without an answer, then bought again elsewhere: stays "bought"', async (to) => {
  const a = await one({ status: 'bought' });
  await stopped(a, UPDATE, {}, await a.edit('1', { status: to }));
  expect(status()).toBe(to);
  minutes(1);
  buys();
  expect(await settled(a)).toMatchObject({ status: 'bought' });
  expect(status()).toBe('bought');
});
it('changed from "bought" on purpose, not saved and without an answer: sent again', async () => {
  const a = await one({ status: 'bought' });
  await stopped(a, UPDATE, { saved: false }, await a.edit('1', { status: 'want' }));
  minutes(1);
  expect(await settled(a)).toMatchObject({ status: 'want' });
  expect(status()).toBe('want');
});
it('changed from "bought" on purpose while Notion is busy: an edit of someone else does not bring "bought" back', async () => {
  const a = await one({ status: 'bought' });
  notion.failures.push({ method: 'PATCH', path: /^\/pages\//, status: 429, times: 5 });
  await run((await a.edit('1', { status: 'want' }))());
  expect([status(), notion.failures]).toEqual(['bought', []]);
  minutes(1);
  other({ Notes: cell.text('theirs') })();
  expect(await settled(a)).toMatchObject({ status: 'want', notes: 'theirs' });
});
it('nor does an old change without an answer that was taken back, when it is made again later', async () => {
  const a = await one({ status: 'bought' });
  await stopped(a, UPDATE, { saved: false }, await a.edit('1', { status: 'want' }));
  await a.edit('1', { status: 'bought' });
  minutes(6);
  await run(a.open());
  await a.edit('1', { status: 'want' });
  minutes(1);
  other({ Notes: cell.text('theirs') })();
  expect(await settled(a)).toMatchObject({ status: 'want', notes: 'theirs' });
});
it('a later edit does not make an old unsent value count as recent again', async () => {
  const a = await one({ qty: 1 });
  await stopped(a, UPDATE, { saved: false }, await a.edit('1', { qty: 4 }));
  await a.edit('1', { qty: 1 });
  await run(a.open());
  minutes(30);
  fate = { match: UPDATE, f: { answer: 400, saved: false } }; // the edit is refused, so nothing is settled
  await run((await a.edit('1', { notes: 'x' }))());
  await run((await a.edit('1', { notes: 'y' }))());
  other({ Qty: cell.number(4) })();
  expect(await settled(a)).toMatchObject({ qty: 4, notes: 'y' });
});
it.each([[35, 1], [55, 1]])('pages of rows that take %i s each are read', async (s, pages) => {
  const a = await computer();
  await a.connect(ds);
  notion.addRow(ds, { Name: cell.title('x'), 'Item ID': cell.text('x') });
  const slow = notion.fetch;
  vi.stubGlobal('fetch', async (url: string, init: any) => {
    if (url.includes('/query')) await Promise.race([wait(s * 1000), new Promise((_, no) => init.signal.addEventListener('abort', () => no(new Error('timed out'))))]);
    return slow(url, init);
  });
  await run(a.open());
  expect(await a.items()).toHaveLength(pages);
  expect((await a.state()).error).toBeUndefined();
});
it('a lost answer to a page of rows holds the sync up for about a minute', async () => {
  const a = await one(), from = Date.now();
  fate = { match: (_, p) => p.includes('/query'), f: {} };
  await run(a.open());
  expect((await a.state()).error).toBeUndefined();
  expect(Date.now() - from).toBeLessThan(75_000);
});

describe('a new line', () => {
  let a0: Computer;
  const save = async (f: Fate) => { const a = a0 = await computer(); await a.connect(ds); fate = { match: CREATE, f }; await run((await a.save(line('1')))()); return a; };
  it.each([5, 29, 35, 45, 59, 61, 100, 200])('handled by Notion after %i s: one row', async (s) => {
    const a = await save({ pre: s * 1000, answer: 'ok' });
    await vi.advanceTimersByTimeAsync(60_000);
    await run(a.open()); // must not make another one
    await vi.advanceTimersByTimeAsync(200_000);
    await settled(a);
  });
  it.each(LOST)('%s: one row, by itself within the time a row can still appear', async (_, f) => {
    const a = await save(f);
    expect(notion.of('1').length).toBeLessThanOrEqual(1);
    if (f.saved === false) {
      expect(notion.calls.filter((c) => CREATE(c.method, c.path))).toHaveLength(0);
      expect(await a.waiting()).toEqual(['1']);
      await a.restart(); // not forgotten
      for (let i = 0; i < 6; i++) { minutes(1); await run(a.m.requestSync({ maxAge: 50_000 })); if (i < 2) expect(notion.of('1')).toHaveLength(0); }
    }
    expect(notion.of('1')).toHaveLength(1);
    await settled(a);
    expect([...a.stored.keys()].filter((k) => k.startsWith('notionCreating:'))).toEqual([]);
  });
  it.each(REFUSED)('%s: made in the same pass', async (_, f) => { const a = await save(f); expect(notion.of('1')).toHaveLength(1); await settled(a); });
  it.each([['saved', {}], ['not saved', { saved: false }]] as [string, Fate][])('the worker is stopped, %s: one row', async (_, f) => {
    const a = await computer(); await a.connect(ds);
    await stopped(a, CREATE, f, await a.save(line('1')));
    await run(a.open());
    expect(notion.of('1')).toHaveLength(f.saved === false ? 0 : 1);
    minutes(5);
    await settled(a);
  });
  it.each([['no answer', async (a: Computer) => { fate = { match: CREATE, f: { saved: false } }; await run((await a.save(line('1')))()); }],
    ['worker stopped', async (a: Computer) => stopped(a, CREATE, { saved: false }, await a.save(line('1')))]] as const)('with every list closed, an alarm makes it: %s', async (_, lose) => {
    const a = await computer(); await a.connect(ds);
    await lose(a);
    expect([...a.alarms]).toEqual([['notion', { delayInMinutes: 5.5 }]]);
    minutes(5.5);
    await run(a.m.syncWaiting());
    expect(notion.of('1')).toHaveLength(1);
    notion.calls.length = 0;
    await run(a.m.syncWaiting()); // nothing waits: no traffic
    expect(notion.calls).toEqual([]);
  });
  it('a line Notion refuses is not tried by the alarm, so the alarm does not set itself again', async () => {
    const a = await computer(); await a.connect(ds);
    let tries = 0;
    vi.stubGlobal('fetch', (url: string, init: any) => (init.method === 'POST' && url.endsWith('/pages')
      ? (tries++, Promise.resolve(new Response(JSON.stringify({ code: 'validation_error', message: 'no' }), { status: 400 }))) : notion.fetch(url, init)));
    await run((await a.save(line('1')))());
    expect(tries).toBe(1);
    a.alarms.clear();
    minutes(5.5);
    await run(a.m.syncWaiting());
    expect(tries).toBe(1);
    expect(a.alarms.size).toBe(0);
  });
  it('many unknown lines: little is stored, and each line only once', async () => {
    const a = await computer(); await a.connect(ds);
    vi.stubGlobal('fetch', (url: string, init: any) => (init.method === 'POST' && url.endsWith('/pages') ? Promise.resolve(new Response('{}', { status: 502 })) : notion.fetch(url, init)));
    const written: number[] = [], set = a.local.set;
    vi.spyOn(a.local, 'set').mockImplementation(async (o) => { if (Object.keys(o)[0]!.startsWith('notionCreating:')) written.push(JSON.stringify(o).length); return set(o); });
    await run((await a.save(...Array.from({ length: 12 }, (_, i) => line('n' + i, { description: 'd'.repeat(9000), specs: { size: 's'.repeat(3000) } }))))());
    expect(written).toHaveLength(12);
    expect(Math.max(...written)).toBeLessThan(1500);
  });
  it('storage full: the line is not sent, and the reason is told', async () => {
    const a = await computer(); await a.connect(ds);
    const set = a.local.set;
    vi.spyOn(a.local, 'set').mockImplementation(async (o) => { if (Object.keys(o)[0]!.startsWith('notionCreating:')) throw new Error('Resource::kQuotaBytes quota exceeded'); return set(o); });
    await run((await a.save(line('1')))());
    expect(notion.rows()).toEqual([]);
    expect(problems(await a.state())).toMatch(/no space left/);
    vi.restoreAllMocks();
  });
  it('what others and this computer changed before the row was found: both stay', async () => {
    const a = await save({ then: () => { other({ Status: cell.select('bought'), Notes: cell.text('theirs') })(); return a0.edit('1', { qty: 7 }); } });
    expect(await settled(a)).toMatchObject({ status: 'bought', notes: 'theirs', qty: 7 });
  });
  it.each([['before', 0], ['after', 90_000]])('deleted here %s its row appears: it does not come back', async (_, pre) => {
    const a = await save({ pre });
    await a.remove('1');
    await run(a.m.requestSync());
    await vi.advanceTimersByTimeAsync(60_000);
    await run(a.open());
    expect(notion.of('1')).toEqual([]);
    expect(await a.items()).toEqual([]);
    expect(await a.waiting()).toEqual([]);
  });
  it('deleted here and never made: the delete is forgotten in the end', async () => {
    const a = await save({ saved: false });
    await a.remove('1');
    await run(a.open());
    minutes(5);
    await run(a.open());
    expect(await a.waiting()).toEqual([]);
    expect([...a.stored.keys()].filter((k) => k.startsWith('notionCreating:'))).toEqual([]);
  });
});

describe('a deleted line', () => {
  it.each([...LOST, ...REFUSED])('%s: the row goes to the trash', async (_, f) => {
    const a = await one();
    await a.remove('1');
    fate = { match: UPDATE, f };
    await run(a.open());
    expect(notion.of('1')).toEqual([]);
    expect(await a.waiting()).toEqual([]);
  });
  it('saved, never answered: sent once', async () => {
    const a = await one();
    await a.remove('1');
    notion.calls.length = 0;
    fate = { match: UPDATE, f: {} };
    await run(a.open());
    expect(notion.calls.filter((c) => c.method === 'PATCH')).toHaveLength(1);
  });
});

describe('setting up', () => {
  it('a new database without an answer is not asked for twice, and the message says where to look', async () => {
    const a = await computer(), n = notion.sources.size;
    fate = { match: (_, p) => p === '/databases', f: {} };
    await expect(run(a.m.createDatabase(notion.token, 'home'))).rejects.toThrow(/may have made it/);
    expect(notion.sources.size).toBe(n + 1);
  });
  it.each(LOST)('missing columns, %s: there after the next pass', async (_, f) => {
    ds = notion.addSource({ Name: { title: {} } }).id;
    const a = await computer();
    await a.connect(ds);
    fate = { match: (m, p) => m === 'PATCH' && p.startsWith('/data_sources/'), f };
    await run((await a.save(line('1')))());
    await settled(a);
    const names = notion.sources.get(ds)!.columns.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
  });
});

it('two rows with one Item ID are named until one is gone', async () => {
  const a = await one();
  const copy = notion.addRow(ds, { Name: cell.title('Copy'), 'Item ID': cell.text('1'), Status: cell.select('bought') });
  await run(a.open());
  expect(problems(await a.state())).toMatch(/two rows for "Item 1"/);
  await run(a.m.requestSync());
  expect(problems(await a.state())).toMatch(/two rows/);
  notion.trash(copy.id);
  await run(a.open());
  expect(problems(await a.state())).toBe('');
});

// Lost, late and refused answers at random on three computers, with stopped workers. Nothing doubled, nothing deleted comes back, no "bought" undone.
describe('any order of lost answers', () => {
  it.each(Array.from({ length: 40 }, (_, i) => i + 1))('seed %i', async (seed) => {
    let x = seed * 7919;
    const rnd = (n: number) => { x = (x * 1103515245 + 12345) % 2147483648; return Math.floor((x / 2147483648) * n); };
    const all = [await computer(), await computer(), await computer()];
    for (const c of all) await c.connect(ds);
    const made = new Set<string>(), gone = new Set<string>(), bought = new Set<string>(), either = new Set<string>();
    const fates = [...LOST.map(([, f]) => f), ...REFUSED.map(([, f]) => f)];
    for (let step = 0; step < 40; step++) {
      const c = all[rnd(3)]!, items = await c.items(), it = items[rnd(items.length)], what = rnd(10);
      if (rnd(2)) fate = { match: (m, p) => UPDATE(m, p) || CREATE(m, p), f: fates[rnd(fates.length)]! };
      if (what < 2 || !it) { made.add('i' + step); await c.save(line('i' + step)); }
      else if (what === 2) await c.edit(it.id, { qty: step + 1 });
      else if (what === 3) { await c.edit(it.id, { status: 'bought' }); bought.add(it.id); }
      else if (what === 4 && it.status !== 'bought') await c.edit(it.id, { status: (['want', 'in-cart', 'dropped'] as const)[rnd(3)]! });
      else if (what === 9) { const [p] = notion.of(it.id); if (p) { notion.edit(p.id, { Status: cell.select('bought') }); bought.add(it.id); } } // by hand in Notion
      else if (what === 5) {
        // Known limit: when the computer that made the line never heard of its row, it cannot know that someone trashed that row, and makes it again.
        for (const o of all) if (o !== c && (await o.item(it.id)) && !(await o.m.db.rows.get([ds, it.id]))) either.add(it.id);
        await c.remove(it.id);
        gone.add(it.id);
      } else if (what === 6) {
        // Stopped at a random moment of a pass.
        void c.open().catch(() => {});
        await run(wait(rnd(20) * 200));
        await c.restart();
        const now = Date.now(); // nor does it send again what was refused
        vi.clearAllTimers(); // sets the clock back as well
        vi.setSystemTime(now);
      } else await run(c.open());
      if (rnd(3) === 0) minutes(rnd(3));
    }
    fate = undefined;
    for (let round = 0; round < 3; round++) { minutes(5); for (const c of all) await run(c.open()); }
    for (const id of either) if (notion.of(id).length) gone.delete(id);
    const left = [...made].filter((id) => !gone.has(id)).sort();
    expect(notion.rows().map((p) => notion.show(p).properties['Item ID'].rich_text[0].plain_text).sort()).toEqual(left);
    const lists = await Promise.all(all.map(async (c) => (await c.items()).map((i) => [i.id, i.status, i.qty])));
    expect(lists[0]!.map((i) => i[0]).sort()).toEqual(left);
    expect(lists[1]).toEqual(lists[0]);
    expect(lists[2]).toEqual(lists[0]);
    for (const [id, s] of lists[0]!) if (bought.has(id as string)) expect([id, s]).toEqual([id, 'bought']);
    for (const c of all) expect(await c.waiting()).toEqual([]);
  });
});
