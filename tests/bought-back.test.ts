import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListId } from '../src/lib/lists';
import type { Item } from '../src/lib/schema';
import { emptyExtracted } from '../src/lib/extracted';
import { PROPERTIES } from '../src/sinks/rows';
import { answer } from './answers';
import { cell, NotionSim, plain } from './notion-sim';
import { computer, full, go, turns, type Computer } from './sync-client';

// "Bought" that someone else set, on a line that OpenCart itself deletes: a save used it up, a move or its Undo took it away, Undo on To sort removed it.
// The answer to every request gets lost, and the worker stops before and after every request.
let notion: NotionSim, ds: string, ds2: string;
beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 25, 3, 0, 10), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.stubGlobal('navigator', {});
  notion = new NotionSim();
  ds = notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id;
  ds2 = notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id;
  vi.stubGlobal('fetch', notion.fetch);
  return () => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); };
});
const minutes = (n: number) => vi.setSystemTime(Date.now() + n * 60_000);
const bought = { Status: cell.select('bought') };
const itemId = (p: any) => plain(notion.show(p).properties['Item ID']);
/** Also those in the trash. */
const page = (id: string) => [...notion.pages.values()].find((p) => itemId(p) === id)!;
const status = (id: string) => notion.show(page(id)).properties.Status.select.name;
const brief = (items: Item[]) => items.map((i) => i.status + ' ' + i.qty).sort();
const rows = (at: string) => notion.rows(at).map((p) => { const x = notion.show(p).properties; return x.Status.select.name + ' ' + x.Qty.number; }).sort();
const line = (id: string, o: Partial<Item>) => full('1', { id, project: 'P', ...o });
/** The old worker is gone, with all it was waiting for. */
const again = async (c: Computer) => { const now = Date.now(); vi.clearAllTimers(); vi.setSystemTime(now); await c.restart(); };

const HOWS = ['no connection from there on', 'done, but the answer is lost', 'done, but the answer is lost, and no connection after it', 'not done, and refused', 'the worker stops before it', 'the worker stops after it'] as const;
/** The next one is done, its answer is lost, and nothing gets through after it. */
const cut = (method: string, path: RegExp) => {
  notion.failures.push({ method, path, status: 502, after: true });
  const own = notion.before;
  notion.before = async (...a) => { if (!notion.failures.length) notion.offline = true; await own?.(...a); };
};
/** A sync that is disturbed at its n-th request. False: it had fewer. */
async function disturbed(c: Computer, list: ListId, n: number, how: (typeof HOWS)[number]): Promise<boolean> {
  let count = 0, hit = false;
  const hang = () => new Promise(() => {}), own = notion.before;
  notion.before = async (method, path, body, key) => {
    await own?.(method, path, body, key);
    if (++count !== n) return;
    hit = true;
    const exact = new RegExp('^' + path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
    if (how === 'no connection from there on') notion.offline = true;
    else if (how === 'done, but the answer is lost') notion.failures.push({ method, path: exact, status: 502, after: true });
    else if (how === 'not done, and refused') notion.failures.push({ method, path: exact, status: 403 });
    else if (how === 'the worker stops before it') await hang();
    else if (how === 'the worker stops after it') notion.after = hang;
    else cut(method, exact);
  };
  const sync = c.on(list).open().catch(() => {});
  if (how.startsWith('the worker')) { let done = false; void sync.then(() => { done = true; }); for (let i = 0; i < 40 && !done; i++) { await vi.advanceTimersByTimeAsync(50); await turns(3); } await again(c); }
  else await go(sync);
  notion.before = own; notion.after = undefined; notion.offline = false; notion.failures = [];
  return hit;
}

interface Case { c: Computer; /** Where the line is deleted. */ list: ListId; at: string; id: string; /** What is there in the end when it was bought, and when not. */ kept: string[]; gone: string[]; /** The other line, or list, as the person left it. */ rest(): Promise<void> }
async function connected(...items: Item[]) {
  const c = await computer();
  await c.connect(ds);
  await go((await c.save(...items))());
  minutes(5);
  return c;
}
/** The cart has 3: the one In cart and the two from Want. */
const cart = (c: Computer) => answer((a) => c.m.saveItems([line('fresh', { capturedFrom: 'cart', status: 'in-cart', qty: 3, notes: '', tags: [] })], a, ds), 'update');
const CASES: [string, () => Promise<Case>][] = [
  ['a cart uses up a line in Want', async () => {
    const c = await connected(line('w', { status: 'want', qty: 2 }), line('c', { status: 'in-cart', qty: 1 }));
    await cart(c);
    expect(brief(await c.items())).toEqual(['in-cart 3']);
    return { c, list: c.m.MAIN, at: ds, id: 'w', kept: ['bought 2', 'in-cart 3'], gone: ['in-cart 3'], rest: async () => expect(await c.item('c')).toMatchObject({ status: 'in-cart', qty: 3 }) };
  }],
  ['"Save as In cart" uses up a line in Want', async () => {
    const c = await connected(line('w', { status: 'want', qty: 2 }), line('c', { status: 'in-cart', qty: 1 }));
    await answer((a) => c.m.saveItems([line('fresh', { capturedFrom: 'item', status: 'in-cart', qty: 2 })], a, ds), 'add');
    return { c, list: c.m.MAIN, at: ds, id: 'w', kept: ['bought 2', 'in-cart 3'], gone: ['in-cart 3'], rest: async () => {} };
  }],
  ...[false, true].map((equal): [string, () => Promise<Case>] => [equal ? 'a move combines it with an equal line' : 'a move', async () => {
    const c = await connected(line('w', { status: 'want', qty: 2 })), b = (await c.m.addList('B')).id;
    if (equal) await c.on(b).save(line('t', { status: 'want', qty: 5 }));
    await c.m.moveItems(c.m.MAIN, b, ['w']);
    return { c, list: c.m.MAIN, at: ds, id: 'w', kept: ['bought 2'], gone: [], rest: async () => expect(brief(await c.on(b).items())).toEqual([equal ? 'want 7' : 'want 2']) };
  }]),
  ['Undo of a move', async () => {
    const c = await connected(line('w', { status: 'want', qty: 2 })), b = (await c.m.addList('B')).id, B = c.on(b);
    await B.connect(ds2);
    const r = await c.m.moveItems(c.m.MAIN, b, ['w']);
    await go(B.open()); await go(c.open());
    minutes(5);
    await c.m.undoMove(c.m.MAIN, b, r.by);
    return { c, list: b, at: ds2, id: r.done[0]!, kept: ['bought 2'], gone: [], rest: async () => expect(brief(await c.items())).toEqual(['want 2']) };
  }],
];

describe.each(CASES)('%s', (_, make) => {
  /** Both computers and Notion say the same, and nothing waits. */
  async function rests({ c, list, at, id, rest }: Case, want: string[]) {
    const C = c.on(list);
    // First, because a database that is opened later would be the one of the second computer.
    await C.items(); await rest();
    const d = await computer();
    await d.connect(at);
    for (let i = 0; i < 3; i++) { minutes(6); await go(C.open()); await go(d.open()); }
    expect([brief(await C.items()), brief(await d.items()), rows(at), page(id).in_trash, await C.waiting()]).toEqual([want, want, want, !want.includes('bought 2'), []]);
    await rest();
  }
  it('someone else marked it as bought: the row is never in the trash, and it comes back', async () => {
    const x = await make();
    notion.edit(page(x.id).id, { ...bought, Notes: cell.text('paid by Dad') });
    notion.before = (m, _p, body) => { expect(m === 'PATCH' && body.in_trash === true).toBe(false); };
    await rests(x, x.kept);
    expect((await x.c.on(x.list).item(x.id))!.notes).toBe('paid by Dad');
    // Deleted by a person now: it goes, bought or not.
    notion.before = undefined;
    await x.c.on(x.list).remove(x.id);
    await rests(x, x.gone);
  });
  it('any other change goes with the row, for one request more than a delete by a person', async () => {
    const x = await make(), C = x.c.on(x.list);
    notion.edit(page(x.id).id, { Status: cell.select('dropped'), Notes: cell.text('theirs') });
    await go(C.open());
    const calls = notion.calls.filter((k) => k.path === '/pages/' + page(x.id).id);
    expect(calls.slice(-2).map((k) => k.method)).toEqual(['GET', 'PATCH']);
    await rests(x, x.gone);
  });
  it.each(HOWS)('at every request: %s', async (how) => {
    // Bought before the sync, or by someone between the look at the row and the request for the trash.
    for (const between of [false, true]) for (let n = 1, hit = true; hit; n++) {
      const x = await make(), at = page(x.id).id;
      minutes(1);
      let marked = !between;
      if (marked) notion.edit(at, bought);
      else notion.before = (m, path, body) => { if (!marked && m === 'PATCH' && path === '/pages/' + at && body.in_trash) { marked = true; notion.edit(at, bought); } };
      hit = await disturbed(x.c, x.list, n, how);
      await rests(x, x.kept);
      expect(marked).toBe(true);
      notion.before = undefined;
      notion.pages.clear();
      x.c.m.closeAll();
      expect(n).toBeLessThan(40);
    }
  }, 60_000);
});

it('a line deleted by a person goes, also when someone else has marked it as bought', async () => {
  const c = await connected(line('w', { status: 'want', qty: 2 }));
  await c.remove('w');
  notion.edit(page('w').id, bought);
  await go(c.open());
  expect([await c.items(), page('w').in_trash]).toEqual([[], true]);
});
it('someone else deleted the row: it stays deleted, although it was bought', async () => {
  const c = await connected(line('w', { status: 'want', qty: 2 }), line('c', { status: 'in-cart', qty: 1 }));
  await cart(c);
  notion.edit(page('w').id, bought);
  notion.trash(page('w').id);
  await go(c.open());
  expect([brief(await c.items()), page('w').in_trash]).toEqual([['in-cart 3'], true]);
});
it('its row was being made and the answer was lost: found, and bought by someone since', async () => {
  const c = await computer();
  await c.connect(ds);
  cut('POST', /^\/pages$/);
  await go((await c.save(line('w', { status: 'want', qty: 2 })))());
  notion.before = undefined; notion.offline = false;
  await c.save(line('c', { status: 'in-cart', qty: 1 }));
  await cart(c);
  minutes(1);
  notion.edit(page('w').id, bought);
  for (let i = 0; i < 2; i++) { minutes(6); await go(c.open()); }
  expect([brief(await c.items()), rows(ds)]).toEqual([['bought 2', 'in-cart 3'], ['bought 2', 'in-cart 3']]);
});

describe('Undo on To sort', () => {
  /** 2 of the 5 In cart were bought. */
  async function sorted(sent: boolean, o: Partial<Item> = {}, qty = 2) {
    const c = await computer(), list = c.m.MAIN;
    await c.connect(ds);
    await c.save(line('L', { status: 'in-cart', qty: 5, ...o }));
    if (sent) { await go(c.open()); minutes(5); }
    const row = { ...emptyExtracted(), name: 'Item 1', price: 80, currency: 'THB', productId: '1', variants: full('1').variants, qty, orderId: 'A' };
    await c.m.recordPurchases(list, { site: 's.test', adapterVersion: null as any, recordedBy: 'Som', rows: [row], ticked: [0] });
    const p = (await c.m.db.purchases.toArray())[0]!;
    await c.m.confirmPurchases(list, [{ id: p.id, parts: [{ line: (await c.item('L'))!, qty }] }]);
    return { c, undo: () => c.m.undoPurchase(list, p.id), part: (await c.items()).find((i) => i.status === 'bought')!.id };
  }
  const rests = async (c: Computer, want: string[]) => {
    for (let i = 0; i < 3; i++) { minutes(6); await go(c.open()); }
    expect([brief(await c.items()), rows(ds), await c.waiting()]).toEqual([want, want, []]);
  };
  it('the part goes, also when someone else wrote on it', async () => {
    const { c, undo, part } = await sorted(true);
    await go(c.open());
    minutes(5);
    await undo();
    notion.edit(page(part).id, { Notes: cell.text('theirs') });
    await rests(c, ['in-cart 5']);
  });
  it('someone else took the "bought" of the part back and then bought it: it stays', async () => {
    const { c, undo, part } = await sorted(true);
    await go(c.open());
    minutes(5);
    notion.edit(page(part).id, { Status: cell.select('want') });
    await go(c.open());
    expect((await c.item(part))!.status).toBe('want');
    minutes(5);
    await c.edit(part, { status: 'bought' });
    notion.edit(page(part).id, bought);
    await undo();
    await rests(c, ['bought 2', 'in-cart 5']);
  });
  // became: all 5 were bought, and the line itself was marked. Its row is made as bought.
  it.each(HOWS.flatMap((how) => [[how, 2], [how, 5]] as const))('the rows are made, and at every request: %s (%i of 5 bought)', async (how, qty) => {
    for (let n = 1, hit = true; hit; n++) {
      const { c, undo } = await sorted(false, {}, qty);
      hit = await disturbed(c, c.m.MAIN, n, how);
      await undo();
      minutes(n % 2 ? 1 : 8);
      await rests(c, ['in-cart 5']);
      notion.pages.clear();
      c.m.closeAll();
      expect(n).toBeLessThan(40);
    }
  }, 60_000);
  it('the row was made as bought, the answer was lost, and someone changed it later: "bought" wins', async () => {
    const { c, undo } = await sorted(false, {}, 5);
    cut('POST', /^\/pages$/);
    await go(c.open());
    await undo();
    notion.before = undefined; notion.offline = false;
    minutes(20);
    notion.edit(page('L').id, { Status: cell.select('want') });
    minutes(20);
    notion.edit(page('L').id, bought);
    await rests(c, ['bought 5']);
    expect(status('L')).toBe('bought');
  });
});
