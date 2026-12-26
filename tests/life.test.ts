import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { answerText } from '../src/entrypoints/popup/answers';
import { emptyExtracted, type Extracted } from '../src/lib/extracted';
import type { ListId } from '../src/lib/lists';
import { toItem } from '../src/lib/merge';
import { matchPurchases, type Part } from '../src/lib/purchases';
import { ItemSchema, type Item, type Status } from '../src/lib/schema';
import { PROPERTIES } from '../src/sinks/rows';
import { newPrice, resultText } from '../src/ui/sort-words';
import { money } from '../src/ui/logic';
import { NotionSim } from './notion-sim';
import { computer, go, type Computer } from './sync-client';

// The whole life of a line in one random run: saved as Want, as In cart and from the cart, recorded, sorted, split, undone, changed by hand and moved.
// It is compared with what the words said before each click, not with the code that made them.

const SITE = 's.test';
const page = (o: Partial<Extracted>): Extracted => ({ ...emptyExtracted(), name: 'Item 1', currency: 'THB', url: 'https://s.test/p/1', productId: '1', variants: [{ name: null, value: 'Red' }], seller: 'Shop A', ...o });
const round = (n: number) => +n.toFixed(3);
const sum = (items: Item[], ...of: Status[]) => round(items.filter((l) => !of.length || of.includes(l.status)).reduce((n, l) => n + l.qty, 0));
const random = (seed: number) => { let x = seed * 7919; const rnd = (n: number) => (x = (x * 48271) % 2147483647) % n; return { rnd, one: <T,>(xs: readonly T[]) => xs[rnd(xs.length)]! }; };
const num = (text: string, re: RegExp) => Number(re.exec(text)?.[1] ?? NaN);

/** One person at one computer. say: what was done, for the message when something is wrong. LIVES=200 runs more of them. */
function person(c: Computer, { rnd, one }: ReturnType<typeof random>, lists: ListId[]) {
  const say: string[] = [];
  const items = async (l: ListId) => (await c.db(l).items.toArray());
  const every = async () => (await Promise.all(lists.map(items))).flat();
  /** All pieces on all lists, as they must be. */
  let pieces = 0, order = 0;
  const away = new Set<string>(), /** By line the order that made it Bought last. */ owner = new Map<string, string>();
  const same = (a: Item[], b: Item[], but: Set<string>) => { for (const l of a) if (!but.has(l.id)) expect(b.find((x) => x.id === l.id), say.join('\n')).toEqual(l); };
  const ds = async (l: ListId) => { const k = await c.m.of(l).getConfig(); return k?.token ? k.dataSourceId : undefined; };

  async function save(l: ListId): Promise<string[]> {
    const how = one(['want', 'in-cart', 'cart'] as const), qty = 1 + rnd(6), own = rnd(2) ? { project: one(['P', 'Q']), tags: one([[], ['a']]) } : { project: null, tags: one([[], [], ['b']]) };
    const fresh = () => [toItem(page({ productId: id, qty, price }), { site: SITE, capturedFrom: how === 'cart' ? 'cart' : 'item', adapterVersion: null, status: how === 'cart' ? undefined : how, addedBy: 'Som', ...own })];
    const id = one(['1', '1', '2']), price = one([100, 80, 80]), before = await items(l), of = (all: Item[]) => all.filter((x) => x.productId === id);
    let r = await c.m.of(l).saveItems(fresh(), {}, await ds(l));
    const [q] = r.duplicates, o = q && one(q.options), text = q ? answerText(o!, q) : r.same.length ? 'same' : 'new';
    say.push('save ' + how + ' ' + qty + ' ' + JSON.stringify(own) + ': ' + text);
    if (q) {
      expect(await items(l)).toEqual(before);
      r = await c.m.of(l).saveItems(fresh(), { [q.key]: { option: o!.id, seen: q.seen } }, await ds(l));
      expect(r.duplicates).toEqual([]);
    }
    const after = await items(l), touched = new Set(o?.changes.flatMap((x) => x.was?.id ?? []));
    same(before, after, touched);
    // Bought is never touched by a save.
    same(before.filter((x) => x.status === 'bought'), after, new Set());
    const [a, b] = [of(before), of(after)], info = say.join('\n');
    const now = o && after.find((x) => (o.changes[0]!.was ? x.id === o.changes[0]!.was.id : !before.some((y) => y.id === x.id)))!;
    if (how === 'cart') expect(sum(b, 'in-cart'), info).toBe(qty);
    else if (!q) expect(sum(b, how), info).toBe(sum(a, how) + qty);
    if (text.startsWith('Add')) { expect(now!.qty, info).toBe(num(text, /= ([\d.]+)/)); expect(now!.qty, info).toBe(num(text, /: ([\d.]+) \+/) + qty); }
    if (text.startsWith('Replace')) expect(now!.qty, info).toBe(num(text, /(?:becomes|stays) ([\d.]+)/));
    if (/^Update.*?: ([\d.]+) In cart(,|$| instead)/.test(text)) expect(now!.qty, info).toBe(num(text, /: ([\d.]+) In cart/));
    // What leaves Want is said, and goes In cart.
    const from = o?.changes.find((x) => x.was?.status === 'want' && how !== 'want')?.was;
    if (from) {
      const left = after.find((x) => x.id === from.id && x.status === 'want')?.qty ?? 0;
      expect(left ? num(text, /, ([\d.]+)(?: of .+)? stays? in Want/) : /nothing left/.test(text), info).toBe(left || true);
    } else if (how !== 'want') expect(sum(b, 'want'), info).toBe(sum(a, 'want'));
    if (how !== 'cart' || !/Dropped/.test(text)) expect(sum(b, 'dropped'), info).toBe(sum(a, 'dropped'));
    // A new price is said.
    const base = o && (o.changes[0]!.was ?? o.line);
    if (base && now && now.status !== 'dropped') expect(now.price !== base.price, info).toBe(text.includes('Price'));
    // The project of a line never changes.
    for (const x of before) { const y = after.find((z) => z.id === x.id); if (y) expect(y.project, info).toBe(x.project); }
    pieces = round(pieces + sum(b) - sum(a));
    return r.ids;
  }

  async function record(l: ListId) {
    const rows = Array.from({ length: 1 + rnd(3) }, () => page({ productId: one(['1', '1', '2', null]), qty: 1 + rnd(5), price: one([80, 100, 70, null]), orderId: 'O' + ++order, orderSeen: '2026-12-10T00:00:00.000Z' }));
    const before = await items(l);
    await c.m.recordPurchases(l, { site: SITE, adapterVersion: 's.test@1', recordedBy: 'Som', rows, ticked: rows.map((_, i) => i) });
    expect(await items(l)).toEqual(before);
    say.push('record ' + rows.map((r) => r.orderId + ' x' + r.qty).join(', '));
    return [];
  }

  async function sort(l: ListId): Promise<string[]> {
    const waiting = (await c.db(l).purchases.toArray()).filter((p) => p.state === 'to-sort').slice(0, 1 + rnd(3)), before = await items(l);
    if (!waiting.length) return record(l);
    const match = matchPurchases(before, waiting), seen = new Map(before.map((x) => [x.id, x]));
    const choices: { id: string; parts: Part[] }[] = [], says: { line: Item | null; qty: number; text: string; price: number | null }[] = [];
    for (const [i, p] of waiting.entries()) {
      const parts: Part[] = [];
      if (match[i]!.filled && rnd(2)) parts.push(...match[i]!.parts);
      else for (let left = p.qty; left > 0;) {
        const qty = rnd(2) ? left : 1 + rnd(left), line = one([null, ...before.filter((x) => !parts.some((q) => q.line?.id === x.id))]);
        parts.push(line ? { line, qty } : { line: null, qty, project: one([null, 'P']), tags: [] });
        left -= qty;
      }
      // A line that a row above used up cannot be ticked together with it.
      if (parts.some(({ line }) => line && seen.get(line.id)!.status !== line.status)) continue;
      choices.push({ id: p.id, parts });
      for (const { line, qty } of parts) {
        const at = line && seen.get(line.id)!, text = resultText(at, qty);
        if (at && / none left |had /.test(text)) owner.set(at.id, p.orderId);
        says.push({ line, qty, text, price: line && line.status !== 'bought' && newPrice(line, p) ? p.price : line ? line.price : p.price });
        if (at && at.status !== 'bought') { const stays = num(text, /, ([\d.]+) stays? /); seen.set(at.id, stays ? { ...at, qty: stays } : { ...at, status: 'bought', qty }); }
        say.push(p.orderId + ' x' + qty + ': ' + text);
      }
    }
    const r = await c.m.confirmPurchases(l, choices), after = await items(l), info = say.join('\n');
    expect(r, info).toMatchObject({ done: choices.map((x) => x.id), changed: [] });
    same(before, after, new Set(says.flatMap((x) => x.line?.id ?? [])));
    // Each line is as the words left it, and each part is Bought with its order and the price that was shown.
    for (const [id, x] of seen) { const y = after.find((z) => z.id === id)!; expect([y.status, y.qty, y.project, y.tags], info).toEqual([x.status, x.qty, x.project, x.tags]); }
    for (const x of says.filter((x) => !x.text.startsWith('Already'))) expect(after.some((y) => y.status === 'bought' && y.qty === x.qty && y.price === x.price && y.orders?.some((k) => k.qty === x.qty)), info + money(x.price ?? 0, 'THB')).toBe(true);
    pieces = round(pieces + says.reduce((n, x) => n + (!x.line ? x.qty : x.text.startsWith('Already') || / stays? /.test(x.text) ? 0 : x.qty - num(x.text, /had ([\d.]+)/) || 0), 0));
    return r.ids;
  }

  async function undo(l: ListId): Promise<string[]> {
    const p = one((await c.db(l).purchases.toArray()).filter((x) => x.state === 'sorted'));
    if (!p) return [];
    const before = await items(l);
    let back = 0;
    for (const d of p.done!) {
      // Moved away and back it has another id, and still the order.
      const y = before.find((x) => x.id === d.line) ?? before.find((x) => x.orders?.some((k) => k.id === p.orderId && k.qty === d.qty) && !p.done!.some((k) => k.line === x.id));
      if (y?.status === 'bought' && (owner.get(y.id) ?? p.orderId) === p.orderId) back += d.how === 'new' ? -d.qty : d.how === 'became' ? d.was.qty - d.qty : 0;
    }
    const all = await every(), r = (await c.m.undoPurchase(l, p.id))!, after = await items(l);
    // A line of it is on the other list: nothing was done.
    if (r.moved) {
      say.push('undo ' + p.orderId + ': on the other list');
      expect([r.ids, await every(), await c.db(l).purchases.get(p.id)], say.join('\n')).toEqual([[], all, p]);
      expect(p.done!.some((d) => !before.some((x) => x.id === d.line)), say.join('\n')).toBe(true);
      return [];
    }
    for (const [id, o] of owner) if (o === p.orderId) owner.delete(id);
    say.push('undo ' + p.orderId + ' ' + JSON.stringify(p.done!.map((d) => [d.how, d.qty])) + ' ' + JSON.stringify(r));
    pieces = round(pieces + back);
    // Undone while its line was on the other list: that line keeps the order, also when it comes back.
    if (r.gone) away.add(p.orderId);
    if (!away.has(p.orderId)) expect(after.flatMap((x) => x.orders ?? []).filter((k) => k.id === p.orderId), say.join('\n')).toEqual([]);
    expect((await c.db(l).purchases.get(p.id))!.state).toBe('to-sort');
    return r.ids;
  }

  return {
    say, every, items,
    get pieces() { return pieces; },
    async step(l: ListId, move: boolean): Promise<string[]> {
      const what = rnd(move ? 11 : 10), all = await items(l);
      if (what < 4) return save(l);
      if (what < 5) return record(l);
      if (what < 7) return sort(l);
      if (what < 9 || !all.length) return undo(l);
      const it = one(all);
      if (what === 9) {
        const status = one(['want', 'in-cart', 'bought', 'dropped'] as const);
        await c.on(l).edit(it.id, { status });
        say.push('by hand: ' + it.qty + ' ' + it.status + ' is ' + status);
        return [it.id];
      }
      const to = one(lists.filter((x) => x !== l));
      const r = await c.m.moveItems(l, to, [it.id]);
      say.push('move ' + it.qty + ' ' + it.status + (r.combined ? ', combined' : ''));
      return [];
    },
    async check() {
      const all = await every(), info = say.join('\n');
      expect(sum(all), info).toBe(pieces);
      for (const x of all) { ItemSchema.parse(x); expect(x.qty > 0, info).toBe(true); }
    },
  };
}

it('one computer, two lists: each click does what its words said, and no piece is lost or doubled', async () => {
  for (let seed = 1; seed <= Number(process.env.LIVES ?? 6); seed++) {
    const c = await computer(), lists = [c.m.MAIN, (await c.m.addList('B')).id], r = random(seed), me = person(c, r, lists);
    for (let i = 0; i < 40; i++) { await me.step(r.one(lists), true); await me.check(); }
    c.m.closeAll();
  }
}, 600_000);

describe('two computers and Notion', () => {
  let notion: NotionSim, ds: string;
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 25, 3, 0, 10), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.stubGlobal('navigator', {});
    notion = new NotionSim();
    ds = notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id;
    vi.stubGlobal('fetch', notion.fetch);
    return () => { vi.useRealTimers(); vi.unstubAllGlobals(); };
  });
  const minutes = (n: number) => vi.setSystemTime(Date.now() + n * 60_000);
  const brief = (items: Item[]) => items.map((x) => [x.id.slice(0, 8), x.status, x.qty, x.project, x.price].join(' ')).sort();

  it('in turn, with answers that get lost: both have what the last one saw', async () => {
    for (let seed = 1; seed <= Number(process.env.LIVES ?? 3); seed++) {
      const r = random(seed + 500), a = await computer(), b = await computer(), list = a.m.MAIN, people = [a, b].map((c) => ({ c, me: person(c, r, [list]) }));
      for (const c of [a, b]) await c.connect(ds);
      let pieces = 0;
      for (let i = 0; i < 14; i++) {
        const { c, me } = r.one(people), was = me.pieces;
        const ids = await me.step(list, false), want = brief(await c.items());
        pieces = round(pieces + me.pieces - was);
        if (!r.rnd(3)) notion.failures.push({ method: r.one(['POST', 'PATCH']), path: /^\/pages/, status: 502, after: true });
        await go(c.m.requestSync({ ids }));
        notion.failures = [];
        for (let k = 0; k < 2; k++) { minutes(8); await go(c.open()); }
        const other = people.find((x) => x.c !== c)!.c;
        await go(other.open());
        minutes(3);
        const info = 'seed ' + seed + '\n' + me.say.join('\n');
        expect(brief(await c.items()), info).toEqual(want);
        expect(brief(await other.items()), info).toEqual(want);
        expect([sum(await c.items()), notion.rows(ds).length, await c.waiting()], info).toEqual([pieces, want.length, []]);
      }
      notion.pages.clear();
      for (const c of [a, b]) c.m.closeAll();
    }
  }, 600_000);

  it('at the same time: both end up the same, and what one of them bought stays bought', async () => {
    for (let seed = 1; seed <= Number(process.env.LIVES ?? 3); seed++) {
      const r = random(seed + 900), a = await computer(), b = await computer(), list = a.m.MAIN, people = [a, b].map((c) => ({ c, me: person(c, r, [list]) }));
      for (const c of [a, b]) await c.connect(ds);
      for (let i = 0; i < 8; i++) {
        /** Bought by a click of this turn, and by nobody taken back. */
        const bought = new Set<string>(), back = new Set<string>();
        for (const { c, me } of people) {
          const before = await c.items(), ids = await me.step(list, false);
          const after = await c.items();
          for (const x of after) if (x.status === 'bought' && before.find((y) => y.id === x.id)?.status !== 'bought') bought.add(x.id);
          for (const x of before) if (x.status === 'bought' && after.find((y) => y.id === x.id)?.status !== 'bought') back.add(x.id);
          minutes(1);
          if (r.rnd(2)) await go(c.m.requestSync({ ids }));
        }
        for (let k = 0; k < 3; k++) for (const { c } of people) { minutes(6); await go(c.open()); }
        const [x, y] = [await a.items(), await b.items()], info = 'seed ' + seed + '\nA ' + people[0]!.me.say.join('\nA ') + '\nB ' + people[1]!.me.say.join('\nB ');
        expect(brief(x), info).toEqual(brief(y));
        expect([await a.waiting(), await b.waiting(), notion.rows(ds).length], info).toEqual([[], [], x.length]);
        for (const id of bought) if (!back.has(id)) expect(x.find((l) => l.id === id)?.status, info).toBe('bought');
      }
      notion.pages.clear();
      for (const c of [a, b]) c.m.closeAll();
    }
  }, 600_000);
});
