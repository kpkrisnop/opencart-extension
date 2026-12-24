import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fromV1 } from '../src/lib/migrate';
import { PROPERTIES, toProperties } from '../src/sinks/rows';
import { withTag } from '../src/ui/logic';
import { emptyExtracted as v1Empty, toItem as v1ToItem } from './fixtures/v1/merge';
import { cell, NotionSim, plain } from './notion-sim';
import { computer, go, line as mk, type Computer } from './sync-client';

// Requests, columns and cells. Two-way behaviour is in sync.test.ts.
describe('Notion requests (simulated API)', () => {
  let api: NotionSim, a: Computer, ds: string;
  const only = () => api.show(api.rows()[0]!);
  beforeEach(async () => {
    vi.useFakeTimers({ now: Date.now() + 60_000, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    api = new NotionSim();
    vi.stubGlobal('fetch', api.fetch);
    a = await computer();
    const target = await go(a.m.createDatabase(api.token, 'home'));
    ds = target.dataSourceId;
    await a.m.setConfig({ token: api.token, ...target });
    return () => { vi.useRealTimers(); vi.unstubAllGlobals(); };
  });

  it('saves 3, re-tags 1, syncs twice: exactly 3 rows equal to the local items', async () => {
    const items = [mk('1'), mk('2'), mk('3', { price: null, project: null })];
    await go((await a.save(...items))());
    items[1] = withTag(items[1]!, 'gift, small', true);
    for (let round = 0; round < 2; round++) await go((await a.save(...items))());
    const stored = api.rows();
    expect(stored).toHaveLength(3);
    items.forEach((it, i) => {
      const want = new NotionSim(), w = want.addSource({ Name: { title: {} }, ...PROPERTIES }), row = want.show(want.addRow(w.id, toProperties(it))), got = api.show(stored[i]!);
      const values = (p: any) => Object.fromEntries(Object.entries<any>(p.properties).map(([k, c]) => [k, JSON.parse(JSON.stringify(c[c.type], (key, v) => (key === 'id' || key === 'color' ? undefined : v)))]));
      expect(values(got)).toEqual(values(row));
    });
    expect(api.show(stored[1]!).properties.Tags.multi_select.map((o: any) => o.name)).toEqual(['desk', 'gift small']);
    expect(api.calls.find((c) => c.path === '/pages')!.body.parent).toEqual({ type: 'data_source_id', data_source_id: ds });
  });
  it('finds existing rows without the stored copy', async () => {
    await go((await a.save(mk('1')))());
    await a.m.db.rows.clear();
    await go((await a.save(mk('1')))());
    expect(api.rows()).toHaveLength(1);
  });
  it('a row V1 uploaded is updated after the migration, not created again', async () => {
    const old = v1ToItem({ ...v1Empty(), name: 'Pipe', url: 'https://x.test/1', productId: '1', variant: 'Size: M, Color: Red', qty: 2 }, { site: 's', capturedFrom: 'cart', adapterVersion: null });
    const { id } = api.addRow(ds, { 'Item ID': cell.text(old.id), Name: cell.title('Pipe'), Qty: cell.number(2) });
    await go((await a.save({ ...fromV1(old), qty: 7, updatedAt: new Date().toISOString() }))());
    expect(api.rows()).toHaveLength(1);
    expect(only().id).toBe(id);
    expect(only().properties.Qty.number).toBe(7);
    expect(plain(only().properties.Variant)).toBe('Size: M, Color: Red');
  });
  it('overlapping saves of one item create one row', async () => {
    const first = await a.save(mk('1'));
    const p = first(), q = (await a.save(mk('1', { qty: 5 })))();
    await go(Promise.all([p, q]));
    expect(api.rows()).toHaveLength(1);
    expect(only().properties.Qty.number).toBe(5);
  });
  it('waits for Retry-After on 429', async () => {
    api.failures.push({ method: 'POST', path: /query$/, status: 429, headers: { 'Retry-After': '7' } });
    await go((await a.save(mk('1')))());
    const q = api.calls.filter((c) => c.path.endsWith('/query'));
    expect(q[1]!.at - q[0]!.at).toBeGreaterThanOrEqual(7000);
    expect(api.rows()).toHaveLength(1);
  });
  it('a 5xx after Notion already created the page does not duplicate it', async () => {
    api.failures.push({ method: 'POST', path: /^\/pages$/, status: 502, after: true });
    await go((await a.save(mk('1')))());
    expect(api.rows()).toHaveLength(1);
    expect(await a.waiting()).toEqual([]);
  });
  it('stays near 3 requests per second', async () => {
    api.calls.length = 0;
    await go((await a.save(...['1', '2', '3', '4', '5'].map((i) => mk(i))))());
    const at = api.calls.map((c) => c.at);
    expect(at.length).toBeGreaterThanOrEqual(10);
    for (let i = 3; i < at.length; i++) expect(at[i]! - at[i - 3]!).toBeGreaterThanOrEqual(1000);
  });
  it('adopts an existing database: adds missing columns, keeps its title column, refuses type clashes', async () => {
    const mine = api.addSource({ Product: { title: {} }, Notes: { rich_text: {} } }, 'Mine');
    expect(await go(a.m.adoptDatabase(api.token, { id: mine.id, title: 'Its name before' }))).toEqual({ dataSourceId: mine.id, databaseName: 'Mine' });
    expect(mine.columns.map((c) => c.name)).toEqual(expect.arrayContaining(Object.keys(PROPERTIES)));
    const wrong = api.addSource({ Name: { title: {} }, Price: { rich_text: {} } });
    await expect(go(a.m.adoptDatabase(api.token, { id: wrong.id, title: 'Bad' }))).rejects.toThrow(/"Price" is rich_text, needs number/);
  });
  it('offers only real pages for a new database: saved products are left out and do not use up the limit', async () => {
    const target = (await go(a.m.searchTargets(api.token, 'data_source')))[0]!;
    for (let i = 0; i < 620; i++) api.addRow(target.id, { Name: cell.title('Product ' + i) });
    expect(await go(a.m.searchTargets(api.token, 'page'))).toEqual([{ id: 'home', title: 'Shopping' }]);
    api.notes = Array.from({ length: 620 }, (_, i) => ({ id: 'n' + i, title: 'Note ' + i }));
    const pages = await go(a.m.searchTargets(api.token, 'page'));
    expect(pages.length).toBeGreaterThanOrEqual(500);
    expect(pages.every((p) => p.title.startsWith('Note '))).toBe(true);
    expect((await go(a.m.searchTargets(api.token, 'data_source'))).map((t) => t.title)).toEqual(['OpenCart']);
  });
  it('a row archived in Notion is updated, not duplicated', async () => {
    await go((await a.save(mk('1')))());
    api.rows()[0]!.is_archived = true;
    await a.m.db.rows.clear();
    await go((await a.save(mk('1', { qty: 4, updatedAt: new Date(Date.now() + 60_000).toISOString() })))());
    expect(api.rows()).toHaveLength(1);
    expect(only().properties.Qty.number).toBe(4);
  });
  it('waits for Retry-After when Notion is overloaded (529), also on create', async () => {
    api.failures.push({ method: 'POST', path: /^\/pages$/, status: 529, headers: { 'Retry-After': '20' } });
    await go((await a.save(mk('1')))());
    const c = api.calls.filter((x) => x.path === '/pages');
    expect(c[1]!.at - c[0]!.at).toBeGreaterThanOrEqual(20_000);
  });
  it('never cuts an emoji in half, keeps long names, and merges tags that differ only by case', () => {
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    const notes = 'a'.repeat(1999) + '😀' + 'b'.repeat(2500);
    const p = toProperties(mk('1', { notes, name: 'n'.repeat(2100), project: 'p'.repeat(99) + '😀', tags: ['Desk', 'desk'] })) as any;
    const parts = p.Notes.rich_text.map((t: any) => t.text.content);
    expect(parts.join('')).toBe(notes);
    for (const s of [...parts, p.Project.select.name]) { expect(s).not.toMatch(lone); expect(s.length).toBeLessThanOrEqual(2000); }
    expect(p.Name.title.map((t: any) => t.text.content).join('')).toHaveLength(2100);
    expect(p.Tags.multi_select).toHaveLength(1);
  });
  it('splits long notes instead of cutting them', () => {
    const p = toProperties(mk('1', { notes: 'a'.repeat(4500) }));
    expect(p.Notes!).toMatchObject({ rich_text: [{}, {}, {}] });
  });
});
