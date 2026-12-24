import 'fake-indexeddb/auto';
import { beforeEach, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { dbOf } from '../src/lib/db';
import { addList, MAIN, type ListId } from '../src/lib/lists';
import { getConfig, setConfig } from '../src/sinks/notion';
import { removeItems } from '../src/ui/sync';
import { mountApp } from '../src/ui/app';
import { connector } from '../src/ui/connect';
import { colorOf } from '../src/ui/chips';
import { setNotionColors } from '../src/lib/choices';
import { NotionSim } from './notion-sim';
import { line } from './sync-client';

// The pages, for a list that is not the first one.
let notion: NotionSim, b: ListId;
const until = (ok: () => unknown) => vi.waitFor(async () => { if (!(await ok())) throw new Error('not yet'); });
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
beforeEach(async () => {
  fakeBrowser.reset();
  notion = new NotionSim();
  vi.stubGlobal('fetch', notion.fetch);
  document.body.replaceChildren();
  b = (await addList('Private')).id;
  return () => { vi.unstubAllGlobals(); vi.restoreAllMocks(); };
});
function connect(list: ListId) {
  const msg = document.body.appendChild(document.createElement('p'));
  return connector({ list, kinds: ['data_source'], msg, show: () => {}, stored: async () => {}, say: () => {} });
}

it('a Notion database that another list uses is refused by name, before anything changes in it', async () => {
  const s = notion.addSource({ Name: { title: {} } }, 'Shared');
  await setConfig(MAIN, { token: notion.token, dataSourceId: s.id, databaseName: 'River' });
  await setConfig(b, { token: notion.token });
  await expect(connect(b).use({ id: s.id, title: 'Shared' })).rejects.toThrow('"Shared" already belongs to your list "My list". One Notion database holds one list.');
  expect([s.columns.length, await getConfig(b)]).toEqual([1, { token: notion.token }]);
  await setConfig(MAIN, { token: notion.token });
  expect(await connect(b).use({ id: s.id, title: 'Shared' })).toBe(true);
  expect(await getConfig(b)).toEqual({ token: notion.token, dataSourceId: s.id, databaseName: 'Shared' });
  expect(await getConfig(MAIN)).toEqual({ token: notion.token });
});

it('two lists connected to one database at the same moment: only one gets it', async () => {
  const s = notion.addSource({ Name: { title: {} } }, 'Shared');
  await setConfig(MAIN, { token: notion.token }); await setConfig(b, { token: notion.token });
  const r = await Promise.allSettled([connect(MAIN), connect(b)].map((c) => c.use({ id: s.id, title: 'Shared' })));
  expect(r.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect([await getConfig(MAIN), await getConfig(b)].filter((c) => c!.dataSourceId)).toHaveLength(1);
});

it('the page of a list shows, changes and deletes only its own items, and tells the worker which list it is', async () => {
  const sent: any[] = [];
  vi.spyOn(fakeBrowser.runtime, 'sendMessage').mockImplementation((async (m: any) => { sent.push(m); }) as any);
  await dbOf(MAIN).items.bulkPut([line('1', { name: 'Company' })]);
  await dbOf(b).items.bulkPut([line('1', { name: 'Mine', tags: ['zz'] })]);
  await setNotionColors(MAIN, { tags: { zz: 'red' }, projects: {} });
  await setNotionColors(b, { tags: { zz: 'gray' }, projects: {} });
  await setConfig(b, { token: 'k', dataSourceId: 'dsb' });
  const root = document.body.appendChild(document.createElement('div'));
  mountApp(root, { compact: false, list: b });
  await until(() => q('row'));
  expect(root.textContent).toContain('Mine');
  expect(root.textContent).not.toContain('Company');
  await until(() => colorOf('tags', 'zz') === 'gray');
  (q('row-status') as HTMLSelectElement).value = 'bought';
  q('row-status').dispatchEvent(new Event('change', { bubbles: true }));
  await until(async () => (await dbOf(b).items.get('1'))!.status === 'bought');
  q('row-open').click();
  q('row-check').click(); q('delete').click(); q('confirm-delete').click();
  await until(async () => !(await dbOf(b).items.count()));
  expect(await dbOf(b).deleted.where('ds').equals('dsb').toArray()).toEqual([{ ds: 'dsb', id: '1' }]);
  expect([(await dbOf(MAIN).items.get('1'))!.status, await dbOf(MAIN).deleted.count()]).toEqual(['in-cart', 0]);
  await until(() => sent.length >= 3);
  expect(sent.every((m) => m.list === b)).toBe(true);
  expect(sent.map((m) => m.type)).toContain('open-items');
});

it.each([
  [1, true, 'Delete 1 item? It goes to the trash in Notion and disappears from everyone\'s list.'],
  [2, true, 'Delete 2 items? They go to the trash in Notion and disappear from everyone\'s list.'],
  [1, false, 'Delete 1 item? It is only on this computer.'],
  [2, false, 'Delete 2 items? They are only on this computer.'],
])('the question before a delete, %i ticked, connected: %s; the focus is on Cancel, also after the list was drawn again, and goes back', async (n, connected, text) => {
  vi.spyOn(fakeBrowser.runtime, 'sendMessage').mockImplementation((async () => {}) as any);
  await dbOf(b).items.bulkPut([line('1'), line('2'), line('3')]);
  if (connected) await setConfig(b, { token: 'k', dataSourceId: 'dsb' });
  mountApp(document.body.appendChild(document.createElement('div')), { compact: false, list: b });
  await until(() => q('row') && q('sync').hidden === !connected);
  for (const box of [...document.querySelectorAll<HTMLElement>('[data-testid="row-check"]')].slice(0, n).map((_, i) => i)) document.querySelectorAll<HTMLElement>('[data-testid="row-check"]')[box]!.click();
  const open = () => { q('delete').focus(); q('delete').click(); };
  open();
  expect(document.querySelector('.confirm p')!.textContent).toBe(text);
  expect(document.activeElement).toBe(q('cancel-delete'));
  const before = q('cancel-delete');
  await dbOf(b).items.update('3', { notes: 'from another window' });
  await until(() => q('cancel-delete') !== before);
  expect(document.activeElement).toBe(q('cancel-delete'));
  q('cancel-delete').click();
  expect([!!q('confirm-delete'), document.activeElement]).toEqual([false, q('delete')]);
  open();
  q('cancel-delete').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect([!!q('confirm-delete'), document.activeElement]).toEqual([false, q('delete')]);
  expect(await dbOf(b).items.count()).toBe(3);
});

it('a list whose database belongs to another list says that it has stopped, and goes on only after a database was chosen for it', async () => {
  for (const l of [MAIN, b]) { await dbOf(l).items.clear(); await dbOf(l).deleted.clear(); }
  await dbOf(MAIN).items.bulkPut([line('1'), line('2'), line('3')]);
  await dbOf(b).items.bulkPut([line('2'), line('3')]);
  const s = notion.addSource({ Name: { title: {} } }, 'Own');
  await setConfig(MAIN, { token: notion.token, dataSourceId: 'dsb' }); await setConfig(b, { token: 'k', dataSourceId: 'dsb' }); // the first by 1.6.1
  mountApp(document.body.appendChild(document.createElement('div')), { compact: false, list: MAIN });
  await until(() => q('sync-error').textContent?.includes('Notion database of your list "Private"'));
  expect(q('sync-error').textContent).toContain('2 items are on both lists');
  expect([q('sync-state').textContent, q('sync-refresh').hidden]).toEqual(['Notion: stopped', true]);
  // What is deleted now stays out of the other list's Notion, and the count follows.
  await removeItems(MAIN, ['3']);
  expect(await dbOf(MAIN).deleted.where('ds').notEqual('removed').count()).toBe(0);
  await until(() => q('sync-error').textContent?.includes('1 item is on both lists'));
  await connect(b).disconnect();
  await new Promise((r) => setTimeout(r, 50));
  expect(q('sync-state').textContent).toBe('Notion: stopped');
  expect(await getConfig(MAIN)).toEqual({ token: notion.token });
  // Every database is a question now, the own one too.
  const done = connect(MAIN).use({ id: s.id, title: 'Own' });
  await until(() => q('copy-yes'));
  q('copy-yes').click();
  expect(await done).toBe(true);
  await until(() => q('sync-error').hidden && !q('sync-refresh').hidden);
});

it('a new key is used only once a database is chosen: "Do not copy" leaves the old connection as it was', async () => {
  await dbOf(MAIN).items.clear();
  await dbOf(MAIN).rows.clear();
  await dbOf(MAIN).items.bulkPut([line('1')]);
  const [sales, other] = ['Sales', 'Other'].map((t) => notion.addSource({ Name: { title: {} } }, t)) as [ReturnType<NotionSim['addSource']>, ReturnType<NotionSim['addSource']>];
  notion.keys.set('test_key_two', new Set([sales.id, other.id]));
  const before = { token: notion.token, dataSourceId: sales.id, databaseName: 'Sales' };
  await setConfig(MAIN, before);
  const page = connect(MAIN);
  await page.resume();
  expect(await page.connect('test_key_two')).toBeTruthy();
  expect([page.unused(), await getConfig(MAIN)]).toEqual([true, before]);
  const asked = page.use({ id: other.id, title: 'Other' });
  const refused = expect(asked).rejects.toThrow('Nothing was copied. Your list stays as it is.');
  await until(() => q('copy-no'));
  expect(q('copy-question').textContent).toContain('This list belongs to "Sales".');
  q('copy-no').click();
  await refused;
  expect([await getConfig(MAIN), other.columns.length]).toEqual([before, 1]);
  // Nothing typed: still the new one. The same database takes it without a question.
  expect(await page.connect('')).toBeTruthy();
  expect(await page.use({ id: sales.id, title: 'Sales' })).toBe(true);
  expect([page.unused(), await getConfig(MAIN)]).toEqual([false, { ...before, token: 'test_key_two' }]);
});

it('a new key that was not used is forgotten when the list is disconnected, here or on another page', async () => {
  const s = notion.addSource({ Name: { title: {} } }, 'Sales');
  notion.keys.set('test_key_two', new Set([s.id]));
  const before = { token: notion.token, dataSourceId: s.id, databaseName: 'Sales' };
  for (const how of ['here', 'elsewhere']) {
    await setConfig(MAIN, before);
    const page = connect(MAIN);
    await page.resume();
    await page.connect('test_key_two');
    if (how === 'here') await page.disconnect(); else await fakeBrowser.storage.local.remove('notion');
    await until(() => !page.unused());
    await expect(page.use({ id: s.id, title: 'Sales' })).rejects.toThrow('Not connected.');
    expect(await getConfig(MAIN)).toBeNull();
  }
});

it('a database that another list used last: the question names that list, also for a list that was never connected', async () => {
  const s = notion.addSource({ Name: { title: {} } }, 'Sales');
  await setConfig(b, { token: notion.token, dataSourceId: s.id, databaseName: 'Sales' });
  await connect(b).disconnect();
  await dbOf(MAIN).items.clear(); await dbOf(MAIN).rows.clear();
  await dbOf(MAIN).items.bulkPut([line('1')]);
  await setConfig(MAIN, { token: notion.token });
  const refused = expect(connect(MAIN).use({ id: s.id, title: 'Sales' })).rejects.toThrow('Your list stays as it is.');
  await until(() => q('copy-no'));
  expect(q('copy-question').textContent).toContain('Your list "Private" used "Sales" last, so the two lists would be mixed. If you go on, 1 item that is new or changed is copied to "Sales"');
  q('copy-no').click();
  await refused;
  expect(await getConfig(MAIN)).toEqual({ token: notion.token });
});
