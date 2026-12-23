import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Item } from '../src/lib/schema';
import { NOTION_VERSION } from '../src/sinks/notion';
import { PROPERTIES } from '../src/sinks/rows';
import { cell, NotionSim, plain } from './notion-sim';
import { computer, go, line } from './sync-client';

// Findings of the stage 2 review (docs/reviews/v2-2.md): each test failed before its fix.

let notion: NotionSim, ds: string;
beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 21, 3, 0, 10), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  notion = new NotionSim();
  ds = notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id;
  vi.stubGlobal('fetch', notion.fetch);
  return () => { vi.useRealTimers(); vi.unstubAllGlobals(); };
});
const minutes = (n: number) => vi.setSystemTime(Date.now() + n * 60_000);
const row = (id: string) => notion.of(id)[0]!;
const source = () => notion.sources.get(ds)!;
const lag = () => { notion.index = new Map([...notion.pages].map(([k, p]) => [k, structuredClone(p)])); };
async function pair(...items: Item[]) {
  const a = await computer(), b = await computer();
  await a.connect(ds); await b.connect(ds);
  await go((await a.save(...items))());
  await go(b.open());
  minutes(5);
  notion.calls.length = 0;
  return [a, b] as const;
}

describe('a trashed page around the database removes nothing', () => {
  it.each([['page_id', true], ['page_id', false], ['block_id', true], ['block_id', false]] as const)('parent %s, shared with the key: %s', async (parent, shared) => {
    const [a] = await pair(line('1'), line('2'));
    notion.home = { parent, shared, in_trash: true };
    await go(a.open());
    expect(await a.items()).toHaveLength(2);
    expect((await a.state()).error).toMatch(/in the trash/);
    notion.home.in_trash = false;
    await go(a.open());
    expect(await a.items()).toHaveLength(2);
    expect((await a.state()).error).toBeUndefined();
  });
  it('a row trashed by itself still leaves the list when the page around the database is not shared', async () => {
    const [a] = await pair(line('1'), line('2'));
    notion.home.shared = false;
    notion.trash(row('1').id);
    await go(a.open());
    expect((await a.items()).map((i) => i.id)).toEqual(['2']);
  });
});

describe('writes that Notion refuses or does not confirm', () => {
  const refuse = () => notion.failures.push({ method: 'PATCH', path: /^\/pages/, status: 400, times: 1, message: "Can't edit block that is archived. You must unarchive the block before editing." });
  it('an edit refused as "archived" keeps waiting while the row is not in the trash', async () => {
    const [a] = await pair(line('1'));
    refuse();
    await go((await a.edit('1', { notes: 'mine' }))());
    expect(await a.waiting()).toEqual(['1']);
    expect((await a.state()).failed).toHaveLength(1);
    await go(a.open());
    expect(plain(row('1').properties.Notes)).toBe('mine');
    expect(await a.waiting()).toEqual([]);
  });
  it('and so does a delete', async () => {
    const [a] = await pair(line('1'));
    refuse();
    await a.remove('1');
    await go(a.open());
    expect(await a.items()).toEqual([]);
    expect(await a.waiting()).toEqual(['1']);
    await go(a.open());
    expect(notion.rows()).toEqual([]);
  });
  it('a row made in spite of a 503 is used, also when a search does not show it yet', async () => {
    const [a] = await pair();
    lag();
    notion.failures.push({ method: 'POST', path: /^\/pages$/, status: 503, after: true, times: 1 });
    await go((await a.save(line('1')))());
    expect(notion.rows()).toHaveLength(1);
    expect(await a.waiting()).toEqual([]);
  });
});

describe('deleting while the search index is behind', () => {
  it('a read right after the delete does not bring the line back', async () => {
    const [a] = await pair(line('1'), line('2'));
    notion.edit(row('1').id, { Notes: cell.text('just now') });
    lag();
    await a.remove('1');
    await go(a.m.requestSync());
    expect((await a.items()).map((i) => i.id)).toEqual(['2']);
  });
  it('a line deleted while its row is being made is trashed too', async () => {
    const [a] = await pair();
    lag();
    notion.after = async (method, path) => { if (method === 'POST' && path === '/pages') await a.remove('1'); };
    await go((await a.save(line('1')))());
    notion.after = undefined;
    await go(a.m.requestSync());
    expect(notion.rows()).toEqual([]);
    notion.index = undefined;
    await go(a.open());
    expect(await a.items()).toEqual([]);
  });
});

describe('edits elsewhere are not missed', () => {
  it('an edit that the index showed too late is still read', async () => {
    const [a] = await pair(line('1'), line('2'));
    notion.edit(row('1').id, { Status: cell.select('bought') });
    minutes(10);
    lag();
    notion.index!.get(row('1').id)!.cells = structuredClone(notion.pages.get(row('2').id)!.cells);
    notion.index!.delete(row('1').id); // not in the index yet, while a later edit is
    notion.edit(row('2').id, { Notes: cell.text('later') });
    notion.index!.set(row('2').id, structuredClone(notion.pages.get(row('2').id)!));
    await go(a.m.requestSync());
    notion.index = undefined;
    minutes(10);
    await go(a.open());
    expect((await a.item('1'))!.status).toBe('bought');
  });
});

describe('rows and columns changed by hand', () => {
  it.each(['', 'other'])('Item ID changed to "%s": no junk line, no edit in the wrong row', async (to) => {
    const [a] = await pair(line('1'), line('2'));
    const old = row('1').id;
    notion.edit(old, { 'Item ID': cell.text(to) });
    await go((await a.edit('1', { qty: 7 }))());
    expect(notion.show(notion.pages.get(old)!).properties.Qty.number).toBe(1);
    expect(row('1').properties.Qty.number).toBe(7);
    expect((await a.items()).map((i) => i.id)).toEqual(['1', '2', ...(to ? [to] : [])]);
  });
  it('a row moved to another database is left alone', async () => {
    const [a] = await pair(line('1'), line('2'));
    const other = notion.addSource({ Name: { title: {} }, ...PROPERTIES }), p = notion.pages.get(row('1').id)!;
    const at = (id: string) => source().columns.find((c) => c.id === id)!.name;
    p.cells = Object.fromEntries(Object.entries(p.cells).map(([id, v]) => [other.columns.find((c) => c.name === at(id))!.id, v]));
    p.ds = other.id;
    await go(a.open());
    expect(await a.items()).toHaveLength(2);
    await go((await a.edit('1', { qty: 7 }))());
    expect(notion.show(p).properties.Qty.number).toBe(1);
    expect(notion.rows(ds)).toHaveLength(2);
  });
  it('a column whose type was changed and changed back comes back empty: the values stay, and are filled in again', async () => {
    const [a, b] = await pair(line('1', { notes: 'keep' }), line('2', { notes: 'two' }));
    const c = source().columns.find((x) => x.name === 'Notes')!;
    c.type = 'number';
    await go(a.open());
    expect((await a.state()).missing).toEqual(['Notes']);
    await a.edit('2', { notes: 'edited meanwhile' });
    await go(a.open());
    c.type = 'rich_text';
    for (const p of notion.rows(ds)) p.cells[c.id] = [];
    notion.edit(row('2').id, { Notes: cell.text('two') });
    await go(a.open()); await go(b.open());
    for (const x of [a, b]) {
      expect((await x.item('1'))!.notes).toBe('keep');
      expect((await x.item('2'))!.notes).toBe('edited meanwhile');
    }
    expect(plain(row('1').properties.Notes)).toBe('keep');
  });
});

describe('first contact with a line that is waiting to be sent', () => {
  it.each([['here', 'bought', 'want', -5], ['in Notion', 'want', 'bought', 5]] as const)('"bought" %s stays, also when the other side is newer', async (_, local, remote, offset) => {
    const a = await computer({ pendingSync: ['1'] });
    await a.connect(ds);
    notion.addRow(ds, { Name: cell.title('Item 1'), 'Item ID': cell.text('1'), Qty: cell.number(1), Status: cell.select(remote) });
    await a.m.db.items.put(line('1', { status: local, updatedAt: new Date(Date.now() + offset * 60_000).toISOString() }));
    await go(a.open());
    expect((await a.item('1'))!.status).toBe('bought');
    expect(row('1').properties.Status.select.name).toBe('bought');
  });
});

it('one link that Notion cannot read does not keep the item out', async () => {
  const [a] = await pair();
  await go((await a.save(line('1', { images: ['https://'], url: 'http://[bad' })))());
  expect(row('1').properties.Image.files).toEqual([]);
  expect(row('1').properties.URL.url).toBeNull();
});

it('dates that Notion keeps only to the minute settle after one exchange', async () => {
  notion.minuteDates = true;
  const [a, b] = await pair(line('1'));
  for (const c of [a, b, a]) { await go(c.open()); expect(await c.waiting()).toEqual([]); }
  expect(notion.calls.filter((c) => c.method === 'PATCH')).toEqual([]);
});

it('an answer that breaks off counts as no connection, and the row is not made twice', async () => {
  const [a] = await pair();
  let broken = false;
  vi.stubGlobal('fetch', async (url: string, init: any) => {
    const r = await notion.fetch(url, init);
    if (broken || init.method !== 'POST' || !url.endsWith('/pages')) return r;
    broken = true;
    return new Response('{"object":"pa', { status: 200 });
  });
  await go((await a.save(line('1')))());
  expect(notion.rows()).toHaveLength(1);
  expect(await a.waiting()).toEqual([]);
  expect((await a.state()).failed).toEqual([]);
});

it('a request that is never answered does not stop the sync for good', async () => {
  const [a] = await pair(line('1'));
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => { const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal; }); // on fake time
  let lost = 0;
  vi.stubGlobal('fetch', (url: string, init: any) => (init.method === 'PATCH' && !lost++ ? new Promise((_, no) => init.signal?.addEventListener('abort', () => no(new Error('timed out')))) : notion.fetch(url, init)));
  await go(Promise.race([(await a.edit('1', { notes: 'mine' }))(), new Promise((r) => setTimeout(r, 90_000))]));
  expect(lost).toBe(2);
  expect(plain(row('1').properties.Notes)).toBe('mine');
  expect(await a.waiting()).toEqual([]);
  expect((await a.state()).error).toBeUndefined();
});

it('the simulated Notion speaks the pinned version', () => expect(NOTION_VERSION).toBe('2025-09-03'));
