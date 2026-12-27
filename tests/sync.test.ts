import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Item } from '../src/lib/schema';
import { ItemSchema } from '../src/lib/schema';
import { FIELDS, jpg, PROPERTIES, toProperties } from '../src/sinks/rows';
import { cell, NotionSim, plain } from './notion-sim';
import { computer, go, line, type Computer } from './sync-client';

// Two-way sync against a simulated Notion: docs/stage-2-brief.md, "Dangers to test on purpose", and docs/briefs/2.md, A.

let notion: NotionSim, ds: string;
beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 21, 3, 0, 10), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  notion = new NotionSim();
  ds = notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id;
  vi.stubGlobal('fetch', notion.fetch);
  return () => { vi.useRealTimers(); vi.unstubAllGlobals(); };
});

const minutes = (n: number) => vi.setSystemTime(Date.now() + n * 60_000);
const source = () => notion.sources.get(ds)!;
const row = (id: string) => notion.of(id)[0]!;
const page = (id: string): string => row(id).id;
const cells = (id: string) => row(id).properties;
const writes = () => notion.calls.filter((c) => c.method === 'PATCH' || (c.method === 'POST' && c.path === '/pages'));
/** Two computers that agree on these lines. */
async function pair(...items: Item[]) {
  const a = await computer(), b = await computer();
  await a.connect(ds); await b.connect(ds);
  await go((await a.save(...items))());
  await go(b.open());
  minutes(5);
  notion.calls.length = 0;
  return [a, b] as const;
}
/** What 1.1.0 left behind: rows with its 15 columns, items, no stored copy. */
const OLD = ['Item ID', 'URL', 'Price', 'Currency', 'Original Price', 'Variant', 'Qty', 'Site', 'Tags', 'Project', 'Status', 'Image', 'Captured At', 'Notes'];
async function from110(items: Item[], queued: string[] = []) {
  const s = notion.addSource({ Name: { title: {} }, ...Object.fromEntries(OLD.map((c) => [c, PROPERTIES[c]!])) });
  ds = s.id;
  for (const it of items) {
    notion.addRow(ds, { Name: cell.title(it.name), 'Item ID': cell.text(it.id), URL: cell.url(it.url), Price: cell.number(it.price), Currency: cell.select(it.currency), Variant: cell.text(it.variants.map((v) => v.value).join(', ')), Qty: cell.number(it.qty),
      Site: cell.select(it.site), Tags: cell.tags(...it.tags), Project: cell.select(it.project), Status: cell.select(it.status), Image: cell.image(it.images[0] ?? null), 'Captured At': { date: { start: it.capturedAt } }, Notes: cell.text(it.notes) });
  }
  const a = await computer({ pendingSync: queued, ['notionPages:' + ds]: {} });
  await a.m.setConfig({ token: notion.token, dataSourceId: ds, databaseName: 'OpenCart' });
  await a.m.db.items.bulkPut(items);
  minutes(1);
  return a;
}

describe('a new computer', () => {
  it('fills itself and writes nothing to the shared list', async () => {
    const [a] = await pair(...Array.from({ length: 230 }, (_, i) => line('n' + String(i).padStart(3, '0'))));
    const c = await computer();
    await c.connect(ds);
    await go(c.open());
    expect((await c.items()).map((i) => i.id)).toEqual((await a.items()).map((i) => i.id));
    expect(writes()).toEqual([]);
    expect(notion.rows()).toHaveLength(230);
  });
  it('gets a complete item', async () => {
    const full = line('1', { id: 'uuid-1', productKey: '', productId: '99', name: 'Pipe', variants: [{ name: 'Size', value: 'M' }, { name: 'Color', value: 'Red' }], qty: 2.5, originalPrice: 150, sku: 'SKU-1', seller: 'Shop A',
      description: 'long\ntext', specs: { Weight: '1 kg', 'Inner: size': '2' }, tags: ['a', 'b'], notes: 'two\nlines', addedBy: 'Som', priceBy: 'Dad', status: 'bought', capturedFrom: 'cart' });
    const { productKey } = await import('../src/lib/merge');
    full.productKey = productKey(full.site, full.productId, full.variants);
    const [, b] = await pair(full);
    const got = (await b.items())[0]!;
    expect(ItemSchema.parse(got)).toEqual(got);
    const { specs, updatedAt, adapterVersion, priceHistory, ...rest } = got;
    expect(full).toMatchObject(rest);
    expect(Object.keys(specs)).toHaveLength(2);
    expect(priceHistory.map((p) => p.price)).toEqual([100]);
  });
  it('with items of its own keeps them, and sends those that Notion lacks', async () => {
    await pair(line('1'), line('2'));
    const c = await computer();
    await c.m.db.items.bulkPut([line('2', { notes: 'old copy', updatedAt: '2026-01-01T00:00:00.000Z' }), line('3')]);
    await c.connect(ds);
    await go(c.open());
    expect((await c.items()).map((i) => [i.id, i.notes])).toEqual([['1', ''], ['2', 'old copy'], ['3', '']]);
    expect(notion.rows()).toHaveLength(3);
  });
});

it.each(['Name', 'Produkt'])('an empty database made by hand at the root of the workspace is enough: its columns are added, and two computers share it (title column "%s")', async (title) => {
  notion.sources.clear();
  notion.notes = [];
  notion.home.parent = 'workspace';
  ds = notion.addSource({ [title]: { title: {} } }).id;
  for (let i = 0; i < 3; i++) notion.addRow(ds, {}); // Notion starts a table with empty rows
  const a = await computer(), b = await computer();
  for (const c of [a, b]) {
    expect(await go(c.m.searchTargets(notion.token, 'page'))).toEqual([]);
    const [t] = await go(c.m.searchTargets(notion.token, 'data_source'));
    await go(c.m.adoptDatabase(notion.token, t!));
    await c.connect(t!.id);
  }
  expect(source().columns.map((c) => c.name).sort()).toEqual([title, ...Object.keys(PROPERTIES)].sort());
  await go((await a.save(line('1'), line('2')))());
  await go(b.open());
  expect((await b.items()).map((i) => i.name)).toEqual(['Item 1', 'Item 2']);
  await go((await b.edit('1', { status: 'bought', name: 'New' }))());
  await b.remove('2');
  await go(b.open()); await go(a.open());
  expect(await a.items()).toMatchObject([{ id: '1', status: 'bought', name: 'New' }]);
  // The last line, trashed by hand: seen up to the root, so it is known that the database itself is not in the trash.
  notion.trash(page('1'));
  await go(a.open());
  expect(await a.items()).toEqual([]);
  expect(notion.rows()).toHaveLength(3);
});

describe('one answer is stored in one transaction', () => {
  /** Another computer has filled Notion with 250 lines: three answers. */
  const filled = async () => {
    for (let i = 0; i < 250; i++) notion.addRow(ds, toProperties(line('n' + String(i).padStart(3, '0'))));
    const a = await computer();
    await a.connect(ds);
    return a;
  };
  it('open pages read the whole list again a few times, not once for each row', async () => {
    const a = await filled(), db = a.m.db, making = 'notionCreating:' + ds + ':n001';
    a.stored.set(making, { at: new Date().toISOString(), keys: {} }); // made here, and the answer was lost
    let writes = 0;
    const run = db.transaction.bind(db) as any;
    db.transaction = ((...args: any[]) => { if (args[0] === 'rw') writes++; return run(...args); }) as any;
    await go(a.open());
    expect(await a.items()).toHaveLength(250);
    expect(await db.rows.count()).toBe(250);
    expect(await a.waiting()).toEqual([]);
    expect(writes).toBeLessThan(10);
    expect(a.stored.has(making)).toBe(false);
  });
  it('a row that cannot be stored is named, and the other 249 are there', async () => {
    const a = await filled();
    a.m.db.items.hook('creating', (id) => { if (id === 'n042') throw new Error('odd row'); });
    await go(a.open());
    expect(await a.items()).toHaveLength(249);
    expect(await a.item('n042')).toBeUndefined();
    expect((await a.state()).failed).toEqual([{ id: 'n042', name: '', error: expect.stringContaining('odd row') }]);
  });
});

describe('edits on two computers', () => {
  it('an old copy does not undo a "bought" made elsewhere, also within the same minute', async () => {
    const [a, b] = await pair(line('1'));
    await go((await b.edit('1', { status: 'bought' }))());
    await go((await a.edit('1', { notes: 'for the shelf' }))());
    expect(await a.item('1')).toMatchObject({ status: 'bought', notes: 'for the shelf' });
    expect(cells('1').Status.select.name).toBe('bought');
    await go(b.open());
    expect(await b.item('1')).toMatchObject({ status: 'bought', notes: 'for the shelf' });
  });
  it('a cart saved again on an old copy does not undo a "bought"; changing it back on purpose works', async () => {
    const [a, b] = await pair(line('1'));
    await go((await b.edit('1', { status: 'bought' }))());
    await go((await a.edit('1', { status: 'in-cart' }))());
    expect((await a.item('1'))!.status).toBe('bought');
    await go((await a.edit('1', { status: 'in-cart' }))());
    await go(b.open());
    expect((await b.item('1'))!.status).toBe('in-cart');
  });

  it('sends only the columns that were edited', async () => {
    const [a] = await pair(line('1'));
    await go((await a.edit('1', { qty: 4 }))());
    expect(writes().map((c) => c.body)).toEqual([{ properties: { Qty: { number: 4 } } }]);
  });
  it('both changed the same field: the last save wins, and other fields survive', async () => {
    const [a, b] = await pair(line('1'));
    await go((await b.edit('1', { qty: 5, notes: 'b' }))());
    await go((await a.edit('1', { qty: 7 }))());
    await go(b.open());
    for (const c of [a, b]) expect(await c.item('1')).toMatchObject({ qty: 7, notes: 'b' });
  });
  it('edits made offline are counted, kept over a restart, and sent when the list opens', async () => {
    const [a, b] = await pair(line('1'), line('2'));
    notion.offline = true;
    await go((await a.edit('1', { notes: 'offline' }))());
    await go((await a.save(line('3')))());
    expect(await a.waiting()).toEqual(['1', '3']);
    expect((await a.state()).error).toMatch(/internet connection/);
    await a.restart();
    notion.offline = false;
    await go((await b.edit('1', { status: 'bought' }))());
    await go(a.open());
    expect(await a.waiting()).toEqual([]);
    expect((await a.state()).error).toBeUndefined();
    await go(b.open());
    expect(await b.item('1')).toMatchObject({ status: 'bought', notes: 'offline' });
    expect(await b.items()).toHaveLength(3);
  });
  it('an edit whose message never reached the worker is still sent', async () => {
    const [a] = await pair(line('1'));
    await a.m.db.items.update('1', { notes: 'popup closed' });
    await go(a.open());
    expect(plain(cells('1').Notes)).toBe('popup closed');
  });
  it('the same product saved on two computers gives two lines', async () => {
    const [a, b] = await pair();
    await Promise.all([go((await a.save(line('x1', { productId: 'same' })))()), go((await b.save(line('x2', { productId: 'same' })))())]);
    await go(a.open()); await go(b.open());
    for (const c of [a, b]) expect((await c.items()).map((i) => i.id)).toEqual(['x1', 'x2']);
  });
  it.each(['read', 'write'])('an edit made during a %s is not overwritten', async (during) => {
    const [a, b] = await pair(line('1'));
    await go((await b.edit('1', { notes: 'from b', qty: 3 }))());
    if (during === 'write') await a.edit('1', { project: 'Other' });
    let done = false;
    notion.after = async (method, path) => {
      if (done || !(during === 'read' ? path.endsWith('/query') : method === 'PATCH')) return;
      done = true;
      await a.edit('1', { notes: 'typed here' });
    };
    await go(a.open());
    expect(done).toBe(true);
    expect(await a.item('1')).toMatchObject({ notes: 'typed here', qty: 3 });
    await go(a.open());
    expect(plain(cells('1').Notes)).toBe('typed here');
  });
  it.each(['bought', 'trashed'])('a row %s elsewhere between our read and our write', async (what) => {
    const [a] = await pair(line('1'), line('2'));
    const id = page('1');
    let done = false;
    notion.after = (_m, path) => {
      if (done || !path.includes('/query?')) return; // the last request before edits are sent
      done = true;
      if (what === 'trashed') notion.trash(id); else notion.edit(id, { Status: cell.select('bought') });
    };
    await a.edit('1', { notes: 'mine' });
    await go(a.open());
    expect(done).toBe(true);
    if (what === 'trashed') { expect(await a.item('1')).toBeUndefined(); expect(notion.rows()).toHaveLength(1); }
    else { expect(await a.item('1')).toMatchObject({ status: 'bought', notes: 'mine' }); expect(cells('1').Status.select.name).toBe('bought'); }
  });
  it('an answer from an index that lags behind does not undo an edit', async () => {
    const [a] = await pair(line('1'));
    await go((await a.edit('1', { notes: 'first' }))());
    notion.index = new Map([...notion.pages].map(([k, p]) => [k, structuredClone(p)]));
    await go((await a.edit('1', { notes: 'second' }))());
    await go(a.open());
    expect((await a.item('1'))!.notes).toBe('second');
    minutes(3);
    await go((await a.edit('1', { notes: 'third' }))());
    await go(a.open());
    expect((await a.item('1'))!.notes).toBe('third');
    expect(plain(cells('1').Notes)).toBe('third');
  });
});

describe('deleting', () => {
  it('trashes the row, and the line leaves the other computer', async () => {
    const [a, b] = await pair(line('1'), line('2'));
    await a.remove('1');
    await go(a.m.requestSync());
    expect(notion.rows()).toHaveLength(1);
    await go(b.open());
    for (const c of [a, b]) expect((await c.items()).map((i) => i.id)).toEqual(['2']);
    expect(await a.waiting()).toEqual([]);
  });
  it('offline and with a stopped worker: it is sent later, and no read brings the item back', async () => {
    const [a] = await pair(line('1'), line('2'));
    notion.offline = true;
    await a.remove('1');
    await go(a.open());
    await a.restart();
    expect(await a.waiting()).toEqual(['1']);
    notion.offline = false;
    notion.edit(page('1'), { Notes: cell.text('edited later') });
    notion.failures.push({ method: 'PATCH', path: /pages/, status: 400 });
    await go(a.open());
    expect(await a.items()).toHaveLength(1);
    expect((await a.state()).failed).toHaveLength(1);
    await go(a.open());
    expect(notion.of('1')).toEqual([]);
    expect(await a.items()).toHaveLength(1);
  });
  it('a line that is only missing here is loaded again, never trashed', async () => {
    const [a] = await pair(line('1'), line('2'));
    await a.m.db.items.clear();
    await go(a.open());
    expect(await a.items()).toHaveLength(2);
    expect(writes()).toEqual([]);
  });
  it('without Notion it is local; after connecting again the shared line is back', async () => {
    const [a] = await pair(line('1'));
    await a.m.clearConfig();
    await a.remove('1');
    await a.connect(ds);
    await go(a.open());
    expect(await a.items()).toHaveLength(1);
    expect(writes()).toEqual([]);
  });
  it('a row trashed in Notion wins over a waiting edit; restored, it comes back', async () => {
    const [a, b] = await pair(line('1'), line('2'));
    const id = page('1');
    await a.edit('1', { notes: 'waiting' });
    notion.trash(id);
    await go(a.open()); await go(b.open());
    for (const c of [a, b]) { expect((await c.items()).map((i) => i.id)).toEqual(['2']); expect(await c.waiting()).toEqual([]); }
    expect(notion.pages.get(id)!.in_trash).toBe(true);
    notion.trash(id, false);
    await go(a.open());
    expect(await a.items()).toHaveLength(2);
  });
  it('a row deleted for good (404) does not remove the line; an edit here gives it a new row', async () => {
    const [a] = await pair(line('1'), line('2'));
    notion.pages.delete(page('1'));
    await go(a.open());
    expect(await a.items()).toHaveLength(2);
    expect(notion.rows()).toHaveLength(1);
    await go((await a.edit('1', { qty: 3 }))());
    expect(cells('1').Qty.number).toBe(3);
  });
  it('an item imported again after its delete is kept', async () => {
    const [a] = await pair(line('1'));
    await a.remove('1');
    await go((await a.save(line('1')))());
    expect(await a.items()).toHaveLength(1);
    expect(notion.of('1')).toHaveLength(1);
  });
});

describe('Notion cannot be read: nothing is removed here', () => {
  const cases: [string, () => void, () => void, RegExp][] = [
    ['wrong key', () => { notion.token = 'new'; }, () => { notion.token = 'test_token_1234'; }, /does not accept the key/],
    ['not shared', () => { notion.shared = false; }, () => { notion.shared = true; }, /not shared with this key/],
    ['offline', () => { notion.offline = true; }, () => { notion.offline = false; }, /internet connection/],
    ['data source in the trash', () => { source().in_trash = true; }, () => { source().in_trash = false; }, /in the trash/],
    ['database in the trash, which only its rows show', () => { notion.databasesInTrash.add(source().db); }, () => { notion.databasesInTrash.clear(); }, /in the trash/],
    ['403', () => { notion.failures.push({ method: 'GET', path: /data_sources/, status: 403, times: 1 }); }, () => {}, /may not do this/],
    ['server errors', () => { notion.failures.push({ method: 'POST', path: /query/, status: 503, times: 5 }); }, () => {}, /busy or has a problem/],
  ];
  it.each(cases)('%s', async (_, breakIt, repair, message) => {
    const [a] = await pair(line('1'), line('2'));
    await a.edit('1', { notes: 'mine' });
    breakIt();
    await go(a.open());
    expect(await a.items()).toHaveLength(2);
    const st = await a.state();
    expect(st.error).toMatch(message);
    expect(JSON.stringify(st)).not.toContain('test_token');
    expect(await a.waiting()).toEqual(['1']);
    repair();
    await go(a.open());
    expect((await a.state()).error).toBeUndefined();
    expect(plain(cells('1').Notes)).toBe('mine');
    expect(notion.rows()).toHaveLength(2);
  });
  it('an empty answer removes nothing', async () => {
    const [a] = await pair(line('1'), line('2'));
    notion.index = new Map();
    await go(a.open());
    expect(await a.items()).toHaveLength(2);
    expect(notion.rows()).toHaveLength(2);
  });
  it('another, empty database gets the items and removes none', async () => {
    const [a] = await pair(line('1'), line('2'));
    const other = notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id;
    await a.connect(other);
    await go(a.open());
    expect(await a.items()).toHaveLength(2);
    expect(notion.rows(other)).toHaveLength(2);
    expect(notion.rows(ds)).toHaveLength(2);
  });
  it('Disconnect during a pass stops it and leaves no colours', async () => {
    const [a] = await pair(line('1'));
    notion.after = async (_m, path) => { if (path.endsWith('/query')) { await a.m.clearConfig(); await a.m.setNotionColors(null); } };
    await a.edit('1', { notes: 'x' });
    await go(a.open());
    expect(writes()).toEqual([]);
    expect(await a.m.getNotionColors()).toBeNull();
  });
});

describe('rows edited by hand', () => {
  it('odd values keep the local ones, are not written back, and stop no other row', async () => {
    const [a, b] = await pair(line('1'), line('2'));
    notion.edit(page('1'), { Name: cell.title(''), URL: cell.url('javascript:alert(1)'), Qty: cell.number(0), Price: cell.number(-5), Status: cell.select('maybe'), Image: { files: [{ type: 'file', name: 'x', file: { url: 'https://s3.test/x' } }] }, 'Captured At': { date: null }, Site: cell.select(null) });
    notion.edit(page('2'), { Notes: cell.text('<img src=x onerror=alert(1)>'), Status: cell.select('In cart') });
    for (const c of [a, b]) {
      const before = (await c.item('1'))!;
      await go(c.open());
      const { updatedAt, ...rest } = before;
      expect(await c.item('1')).toMatchObject(rest);
      expect(await c.item('2')).toMatchObject({ notes: '<img src=x onerror=alert(1)>', status: 'in-cart' });
    }
    expect(writes()).toEqual([]);
    await go((await a.edit('1', { qty: 6 }))());
    expect(writes().map((c) => c.body)).toEqual([{ properties: { Qty: { number: 6 } } }]);
  });
  it('a new line gets safe defaults: quantity 0 shows that it is unknown', async () => {
    notion.addRow(ds, { 'Item ID': cell.text('hand'), URL: cell.url('data:text/html,x'), Image: cell.image('javascript:x'), Status: cell.select('?') });
    notion.addRow(ds, { 'Item ID': cell.text('fine'), Name: cell.title('Fine'), Qty: cell.number(2) });
    const [a] = await pair();
    const got = (await a.item('hand'))!;
    expect(ItemSchema.parse(got)).toEqual(got);
    expect(got).toMatchObject({ name: '(no name)', url: '', images: [], qty: 0, status: 'want', productKey: 'hand' });
    expect((await a.item('fine'))!.qty).toBe(2);
    notion.calls.length = 0;
    await go(a.open());
    expect(writes()).toEqual([]);
  });
  it('cleared cells clear the item, once both sides knew the value', async () => {
    const [a] = await pair(line('1', { notes: 'n' }));
    notion.edit(page('1'), { Notes: cell.text(''), Project: cell.select(null), Tags: cell.tags(), Price: cell.number(null) });
    await go(a.open());
    expect(await a.item('1')).toMatchObject({ notes: '', project: null, tags: [], price: null });
  });
  it('a column "Aliases" of 1.7.0 is left alone, and a new database gets none', async () => {
    expect(source().columns.map((c) => c.name)).not.toContain('Aliases');
    const old = notion.addSource({ Name: { title: {} }, ...PROPERTIES, Aliases: { rich_text: {} } }).id;
    const own = notion.addRow(old, { ...toProperties(line('1')), Aliases: cell.text('tube') });
    const c = await computer();
    await c.connect(old);
    await go(c.open());
    expect(await c.item('1')).toMatchObject({ aliases: [] });
    await go((await c.edit('1', { qty: 7, aliases: ['mine'] }))());
    await go((await c.save(line('2', { aliases: ['two'] })))());
    expect(notion.calls.filter((x: any) => JSON.stringify(x).includes('Aliases'))).toEqual([]);
    expect(notion.sources.get(old)!.columns.map((x) => x.name)).toContain('Aliases');
    expect(notion.show(own).properties).toMatchObject({ Qty: { number: 7 }, Aliases: { rich_text: [{ text: { content: 'tube' } }] } });
    expect(await c.item('1')).toMatchObject({ aliases: ['mine'] });
  });
  it('a column that someone removed before the update from 1.7.0 does not come back', async () => {
    const [a] = await pair(line('1'));
    expect(((await a.m.getState(ds)) as any).added).toBe(24); // the number 1.7.0 stored
    source().columns.splice(source().columns.findIndex((c) => c.name === 'SKU'), 1);
    notion.calls.length = 0;
    await go(a.open());
    expect(writes()).toEqual([]);
    expect(source().columns.map((c) => c.name)).not.toContain('SKU');
  });
  it('a price changed in Notion joins the price history', async () => {
    const [a] = await pair(line('1'));
    notion.edit(page('1'), { Price: cell.number(80) });
    await go(a.open());
    expect((await a.item('1'))!.priceHistory.map((p) => p.price)).toEqual([100, 80]);
  });
  it('a row without an Item ID is left alone', async () => {
    const id = notion.addRow(ds, { Name: cell.title('my own note') }).id;
    const [a] = await pair(line('1'));
    await go(a.open());
    expect(await a.items()).toHaveLength(1);
    expect(notion.pages.get(id)!.in_trash).toBe(false);
    expect(writes()).toEqual([]);
  });
  it('two rows with one Item ID: every computer uses the oldest and trashes neither', async () => {
    const [a] = await pair(line('1'));
    minutes(2);
    notion.addRow(ds, { Name: cell.title('Copy'), 'Item ID': cell.text('1'), Qty: cell.number(9) });
    const c = await computer();
    await c.connect(ds);
    for (const x of [a, c]) { await go(x.open()); expect(await x.items()).toMatchObject([{ name: 'Item 1', qty: 1 }]); }
    // A computer that first met the copy moves to the oldest.
    const d = await computer();
    await d.connect(ds);
    const oldest = page('1');
    const hidden = notion.pages.get(oldest)!;
    notion.pages.delete(oldest);
    await go(d.open());
    expect(await d.item('1')).toMatchObject({ name: 'Copy' });
    notion.pages.set(oldest, hidden);
    await go(d.open());
    expect(await d.item('1')).toMatchObject({ name: 'Item 1', qty: 1 });
    expect(notion.rows()).toHaveLength(2);
    // The used one is trashed by hand: the other one takes over.
    notion.trash(oldest);
    await go(a.open());
    expect(await a.item('1')).toMatchObject({ name: 'Copy', qty: 9 });
  });
});

describe('columns', () => {
  it('a renamed column is named in the problem, and the other columns still sync', async () => {
    const [a, b] = await pair(line('1', { notes: 'keep' }));
    notion.renameColumn(source(), 'Notes', 'Remarks');
    await a.edit('1', { notes: 'later', qty: 3 });
    await go(a.open());
    expect((await a.state()).missing).toEqual(['Notes']);
    expect(cells('1').Qty.number).toBe(3);
    await go(b.open());
    expect(await b.item('1')).toMatchObject({ notes: 'keep', qty: 3 });
    expect(source().columns.map((c) => c.name)).not.toContain('Notes');
    expect(await a.waiting()).toEqual(['1']);
    notion.renameColumn(source(), 'Remarks', 'Notes');
    await go(a.open());
    expect((await a.state()).missing).toEqual([]);
    expect(plain(cells('1').Notes)).toBe('later');
  });
  it('a column that was deleted and added again does not clear the values', async () => {
    const [a, b] = await pair(line('1', { notes: 'keep' }), line('2'));
    notion.deleteColumn(source(), 'Notes');
    await go(a.m.adoptDatabase(notion.token, { id: ds, title: 'OpenCart' }));
    for (const c of [a, b]) { await go(c.open()); expect((await c.item('1'))!.notes).toBe('keep'); }
    expect(plain(cells('1').Notes)).toBe('keep');
  });
  it('without the Item ID column nothing is read, sent or removed', async () => {
    const [a] = await pair(line('1'));
    notion.renameColumn(source(), 'Item ID', 'X');
    await go((await a.edit('1', { qty: 2 }))());
    expect((await a.state()).error).toMatch(/"Item ID" is missing/);
    expect(writes()).toEqual([]);
    expect(await a.items()).toHaveLength(1);
  });
  it('a renamed title column still works', async () => {
    const [a, b] = await pair(line('1'));
    notion.renameColumn(source(), 'Name', 'Product');
    await go((await a.edit('1', { name: 'New' }))());
    await go(b.open());
    expect((await b.item('1'))!.name).toBe('New');
  });
  it('gives the pickers the colours of the options', async () => {
    const [a] = await pair(line('1', { tags: ['Desk', 'iot'], project: 'Kitchen' }));
    await go(a.open());
    expect(await a.m.getNotionColors()).toEqual({ tags: { desk: 'blue', iot: 'green' }, projects: { kitchen: 'blue' } });
  });
});

describe('from 1.1.0', () => {
  it('adds the new columns once and fills them; without a waiting edit Notion wins', async () => {
    const items = [line('1', { seller: 'Shop A', specs: { Size: 'M' }, notes: 'local' }), line('2')];
    const a = await from110(items);
    notion.edit(page('1'), { Status: cell.select('bought'), Notes: cell.text('') });
    notion.calls.length = 0;
    await go(a.open());
    expect(await a.item('1')).toMatchObject({ status: 'bought', notes: 'local', seller: 'Shop A' });
    expect(plain(cells('1').Store)).toBe('Shop A');
    expect(plain(cells('1')['Product ID'])).toBe('1');
    expect(notion.rows()).toHaveLength(2);
    expect(await a.waiting()).toEqual([]);
    notion.deleteColumn(source(), 'Store');
    await go(a.open());
    expect(notion.calls.filter((c) => c.method === 'PATCH' && c.path.startsWith('/data_sources'))).toHaveLength(1);
    expect((await a.item('1'))!.seller).toBe('Shop A');
  });
  it.each([['newer here', 5, 'mine'], ['newer in Notion', -5, 'theirs']])('a waiting edit, %s', async (_, offset, notes) => {
    const a = await from110([line('1', { notes: 'mine', updatedAt: new Date(Date.now() + offset * 60_000).toISOString() })], ['1']);
    notion.edit(page('1'), { Notes: cell.text('theirs') });
    minutes(10);
    await go(a.open());
    expect((await a.item('1'))!.notes).toBe(notes);
    expect(plain(cells('1').Notes)).toBe(notes);
  });
  it('a V1 row is the same product on another computer, before and after its new columns are filled', async () => {
    const id = 's.test:55:abc';
    const v1 = line(id, { productKey: id, productId: '55' });
    const a = await from110([v1]);
    const b = await computer();
    await b.connect(ds);
    await go(b.open());
    expect(await b.item(id)).toMatchObject({ productKey: id, productId: '55' });
    await go(a.open()); await go(b.open());
    expect(await b.item(id)).toMatchObject({ productKey: id, productId: '55' });
  });
  it('corrects Shopee pictures once; the item keeps its own address', async () => {
    const shop = 'https://down-th.img.susercontent.com/file/th-123';
    const a = await from110([line('1', { images: [shop] }), line('2', { images: ['https://ae.test/file/x'] })]);
    await go(a.open());
    expect(cells('1').Image.files[0].external.url).toBe(shop + '.jpg');
    expect(cells('2').Image.files[0].external.url).toBe('https://ae.test/file/x');
    expect((await a.item('1'))!.images).toEqual([shop]);
    notion.calls.length = 0;
    minutes(3);
    await go(a.open());
    await go((await a.edit('1', { qty: 2 }))());
    expect(writes().map((c) => c.body)).toEqual([{ properties: { Qty: { number: 2 } } }]);
    expect(cells('1').Image.files[0].external.url).toBe(shop + '.jpg');
  });
  it('changes only Shopee addresses without an extension', () => {
    const base = 'https://down-th.img.susercontent.com/file/';
    expect(jpg(base + 'a_tn')).toBe(base + 'a_tn.jpg');
    for (const u of [base + 'a.jpg', base + 'a.webp', base + 'a@resize_w450_nl.webp', base + 'a/b', 'https://evil.test/x.img.susercontent.com/file/a', 'https://img.susercontent.com.evil.test/file/a', 'https://down-th.img.susercontent.com/other/a', '']) expect(jpg(u)).toBe(u);
  });
});

describe('what Notion changes in a value does not come back as an edit', () => {
  it('cut names, merged tags, commas and long texts', async () => {
    const odd = line('1', { name: 'n'.repeat(60_000), tags: ['Desk', 'desk', 'a, b'], project: 'x, y', notes: 'z'.repeat(5000), url: 'https://x.test/' + 'u'.repeat(3000), seller: '  Shop  ' });
    const [a, b] = await pair(odd);
    for (const c of [a, b]) { await go(c.open()); expect(await c.waiting()).toEqual([]); }
    expect(writes()).toEqual([]);
    expect(await a.item('1')).toEqual(odd);
    expect((await b.item('1'))!.tags).toEqual(['Desk', 'a b']);
  });
  it('an option that exists with another spelling', async () => {
    const [a] = await pair(line('1', { tags: ['Desk'] }));
    await go((await a.save(line('2', { tags: ['desk'] })))());
    await go(a.open());
    expect(await a.waiting()).toEqual([]);
    expect((await a.item('2'))!.tags).toEqual(['desk']);
  });
});

describe('traffic', () => {
  it('a quiet minute costs two requests, and changes nothing in the database', async () => {
    const [a] = await pair(line('1'), line('2'));
    await go(a.open());
    notion.calls.length = 0;
    const put = vi.spyOn(a.m.db.items, 'put'), putRow = vi.spyOn(a.m.db.rows, 'put');
    minutes(1);
    await go(a.m.requestSync({ maxAge: 50_000 }));
    expect(notion.calls.map((c) => c.path)).toEqual(['/data_sources/' + ds, '/data_sources/' + ds + '/query']);
    expect(notion.calls[1]!.body.filter.last_edited_time.on_or_after).toBe('2026-12-21T02:58:00.000Z');
    expect(put).not.toHaveBeenCalled();
    expect(putRow).not.toHaveBeenCalled();
  });
  it('two open lists read once', async () => {
    const [a] = await pair(line('1'));
    await go(Promise.all([a.m.requestSync({ full: true, maxAge: 10_000 }), a.m.requestSync({ full: true, maxAge: 10_000 })]));
    await go(a.m.requestSync({ maxAge: 50_000 }));
    expect(notion.calls.filter((c) => c.path === '/data_sources/' + ds)).toHaveLength(1);
  });
  // Opening is what people do to see the latest list: a trashed row must not stay until the next look, minutes later.
  const opened = () => a0.m.requestSync({ full: true, maxAge: 10_000 });
  let a0: Computer;
  it('a list opened shortly after a look still notices a row trashed since', async () => {
    [a0] = await pair(line('1'), line('2'));
    await go(opened());
    notion.trash(page('1'));
    vi.setSystemTime(Date.now() + 6_000);
    const from = Date.now();
    await go(opened());
    expect((await a0.items()).map((i) => i.id)).toEqual(['2']);
    expect(Date.now() - from).toBeLessThan(10_000);
  });
  it('a list opened while a look is under way still notices a row trashed after it was listed', async () => {
    [a0] = await pair(line('1'), line('2'));
    let second: Promise<unknown> | undefined;
    notion.after = (_, path) => {
      if (second || !path.includes('filter_properties')) return;
      notion.trash(page('1'));
      second = opened();
    };
    await go(opened());
    await go(second!);
    expect((await a0.items()).map((i) => i.id)).toEqual(['2']);
  });
  it('opening again and again costs one look per 10 seconds', async () => {
    [a0] = await pair(line('1'));
    await go(opened());
    const from = Date.now(), all: Promise<unknown>[] = [];
    for (let i = 0; i < 9; i++) { vi.setSystemTime(from + i * 1000); all.push(opened()); await vi.advanceTimersByTimeAsync(0); }
    await go(Promise.all(all));
    expect(notion.calls.filter((c) => c.path.includes('filter_properties'))).toHaveLength(2);
  });
  it('a Refresh meanwhile makes the look that was put off unnecessary', async () => {
    [a0] = await pair(line('1'));
    await go(opened());
    const putOff = opened();
    await vi.advanceTimersByTimeAsync(1000);
    await go(a0.open());
    await go(putOff);
    expect(notion.calls.filter((c) => c.path.includes('filter_properties'))).toHaveLength(2);
  });
  it('a trashed row is noticed while the list stays open', async () => {
    const [a] = await pair(line('1'), line('2'));
    await go(a.open());
    notion.trash(page('1'));
    for (let i = 0; i < 6; i++) { minutes(1); await go(a.m.requestSync({ maxAge: 50_000 })); }
    expect(await a.items()).toHaveLength(1);
  });
});

describe('interrupted', () => {
  it('a pass that could not start does not stop the ones after it', async () => {
    const [a] = await pair(line('1'));
    await a.edit('1', { notes: 'mine' });
    let second: Promise<unknown> | undefined;
    vi.spyOn(a.local, 'set').mockImplementationOnce(async () => { second = a.m.requestSync(); second.catch(() => {}); await vi.advanceTimersByTimeAsync(0); throw new Error('disk full'); });
    await go(a.m.requestSync()).catch(() => {});
    await go(second!).catch(() => {});
    await go(a.open());
    expect(plain(cells('1').Notes)).toBe('mine');
  });
  it.each([1, 3, 6, 10, 14])('a worker stopped at request %i continues: nothing lost or doubled', async (at) => {
    const [a, b] = await pair(line('1'), line('2'));
    await go((await b.edit('2', { status: 'bought' }))());
    await a.edit('1', { notes: 'edited' });
    await a.edit('2', { qty: 8 });
    await a.m.db.items.bulkPut([line('3'), line('4')]);
    let n = 0;
    // The request reaches Notion, but this worker never hears of it.
    const stop = new Promise<void>((stopped) => { notion.after = () => { if (++n < at) return; stopped(); return new Promise(() => {}); }; });
    void a.open();
    await Promise.race([go(stop), go(new Promise((r) => setTimeout(r, 30_000)))]);
    notion.after = undefined;
    await a.restart();
    await go(a.open()); await go(b.open());
    expect(notion.rows()).toHaveLength(4);
    for (const c of [a, b]) {
      expect((await c.items()).map((i) => i.id)).toEqual(['1', '2', '3', '4']);
      expect(await c.item('1')).toMatchObject({ notes: 'edited' });
      expect(await c.item('2')).toMatchObject({ status: 'bought', qty: 8 });
      expect(await c.waiting()).toEqual([]);
    }
  });
});

// Random edits, deletes, hand edits, stopped workers and lost connections on three computers. In the end all must agree.
describe('any order of events', () => {
  const list = async (c: Computer) => (await c.items()).map((i) => [i.id, i.status, i.qty, i.notes, i.tags.join()]);
  it.each(Array.from({ length: 25 }, (_, i) => i + 1))('seed %i', async (seed) => {
    let x = seed * 7919;
    const rnd = (n: number) => { x = (x * 1103515245 + 12345) % 2147483648; return Math.floor((x / 2147483648) * n); };
    const all = [await computer(), await computer(), await computer()];
    for (const c of all) await c.connect(ds);
    const gone = new Set<string>(), made = new Set<string>();
    for (let step = 0; step < 45; step++) {
      const c = all[rnd(3)]!, ids = (await c.items()).map((i) => i.id), id = ids[rnd(ids.length)];
      const what = rnd(11);
      if (what < 2 || !id) { const n = 'i' + step; made.add(n); await c.save(line(n)); }
      else if (what === 2) await c.edit(id, { notes: 'n' + step });
      else if (what === 3) await c.edit(id, { qty: step + 1 });
      else if (what === 4) await c.edit(id, { status: 'bought' });
      else if (what === 5) { await c.remove(id); gone.add(id); }
      else if (what === 6) { const r = notion.rows()[rnd(notion.rows().length)]; if (r) notion.edit(r.id, { Tags: cell.tags('t' + step) }); }
      else if (what === 7) { notion.offline = true; await go(c.m.requestSync()); notion.offline = false; }
      else if (what === 8) await c.restart();
      else await go(rnd(2) ? c.open() : c.m.requestSync());
      if (rnd(3) === 0) minutes(rnd(4));
    }
    for (let round = 0; round < 2; round++) for (const c of all) await go(c.open());
    const [first, ...others] = await Promise.all(all.map(list));
    for (const o of others) expect(o).toEqual(first);
    // Compared through what the rows say.
    expect(first!.map((i) => i[0]).sort()).toEqual([...made].filter((i) => !gone.has(i)).sort());
    expect(notion.rows().map((p) => plain(notion.show(p).properties['Item ID'])).sort()).toEqual(first!.map((i) => i[0]));
    for (const c of all) expect(await c.waiting()).toEqual([]);
    notion.calls.length = 0;
    for (const c of all) await go(c.open());
    expect(writes()).toEqual([]);
  });
});

it('the known columns are the documented ones', () => expect(FIELDS.map((f) => f.column)).toHaveLength(Object.keys(PROPERTIES).length));
