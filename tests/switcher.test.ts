import 'fake-indexeddb/auto';
import { beforeEach, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { dbOf } from '../src/lib/db';
import { exportName } from '../src/lib/export';
import { addList, changeList, getLists, MAIN, setCurrentList, type List, type ListId } from '../src/lib/lists';
import { setConfig } from '../src/sinks/notion';
import { STATE, type SyncState } from '../src/sinks/sync';
import { followInfo, listOfPage, mountSwitcher, stateOf, type ListInfo } from '../src/ui/lists';
import { when } from '../src/ui/sync';
import { line } from './sync-client';

let b: List;
beforeEach(async () => {
  fakeBrowser.reset();
  document.body.replaceChildren();
  history.replaceState(null, '', '/');
  b = await addList('Private');
});
const st = (o: Partial<SyncState> = {}): SyncState => ({ cols: {}, missing: [], failed: [], ...o });

it('the state of a list in a few words', () => {
  const at = '2026-01-02T03:04:00.000Z';
  expect(stateOf(null, 0)).toEqual({ state: 'Only on this computer', bad: false });
  expect(stateOf(null, 3).state).toBe('Only on this computer'); // nothing is waiting where nothing is sent
  expect(stateOf(st(), 0)).toEqual({ state: 'Notion, not synced yet', bad: false });
  expect(stateOf(st({ at }), 0)).toEqual({ state: 'Notion, synced ' + when(at), bad: false });
  expect([stateOf(st({ at }), 1).state, stateOf(st({ at }), 2).state]).toEqual(['1 change waiting', '2 changes waiting']);
  expect(stateOf(st({ at, tried: Date.parse(at), error: 'Notion does not accept the key.' }), 0)).toEqual({ state: 'Problem with Notion at ' + when(at), bad: true });
  expect(stateOf(st({ at, missing: ['Tags'] }), 2)).toEqual({ state: 'Problem with Notion, 2 changes waiting', bad: true });
  expect(stateOf(null, 0, true)).toEqual({ state: 'Sync stopped', bad: true });
});

it('counts for each list what is still to buy there, and follows changes until it is stopped', async () => {
  await dbOf(MAIN).items.clear();
  await dbOf(MAIN).items.bulkPut((['want', 'in-cart', 'bought', 'dropped'] as const).map((status, i) => line('a' + i, { status })));
  await setConfig(b.id, { token: 'k', dataSourceId: 'dsb' });
  let seen = new Map<ListId, ListInfo>(), n = 0;
  const stop = followInfo((i) => { seen = i; n++; });
  await vi.waitFor(() => expect([seen.get(MAIN), seen.get(b.id)]).toEqual([{ state: 'Only on this computer', bad: false, buy: 2, shared: false }, { state: 'Notion, not synced yet', bad: false, buy: 0, shared: true }]));
  await dbOf(b.id).items.put(line('x', { status: 'want' }));
  await vi.waitFor(() => expect(seen.get(b.id)).toEqual({ state: '1 change waiting', bad: false, buy: 1, shared: true }));
  await browser.storage.local.set({ [STATE + 'dsb']: st({ error: 'no' }) });
  await vi.waitFor(() => expect(seen.get(b.id)!.bad).toBe(true));
  stop();
  const before = n;
  await dbOf(b.id).items.clear();
  await browser.storage.local.set({ [STATE + 'dsb']: st() });
  await new Promise((r) => setTimeout(r, 50));
  expect(n).toBe(before);
});

it('the page shows the list in its address, else the one used last, also when the address names one that is gone', async () => {
  expect(await listOfPage()).toBe(MAIN);
  await setCurrentList(b.id);
  expect(await listOfPage()).toBe(b.id);
  history.replaceState(null, '', '?list=main');
  expect(await listOfPage()).toBe(MAIN);
  history.replaceState(null, '', '?list=gone');
  expect(await listOfPage()).toBe(b.id);
});

it('the menu gives the chosen list with its name of now, not the current one, and shows names as text', async () => {
  const picked: List[] = [], s = mountSwitcher({ label: (n) => 'List: ' + n, pick: (l) => picked.push(l) });
  document.body.append(s.el);
  expect(s.el.hidden).toBe(true);
  let lists = await getLists();
  s.set(lists, lists[0]!); s.show(true);
  await changeList(b.id, { name: '<b>Home</b>' });
  lists = await getLists();
  const button = s.el.querySelector<HTMLElement>('.list-btn')!, options = () => [...s.el.querySelectorAll<HTMLElement>('[role=menuitemradio]')];
  button.click();
  s.set(lists, lists[0]!); // renamed while the menu is open
  expect(document.activeElement).toBe(options()[0]);
  expect(options()[1]!.querySelector('b')!.textContent).toBe('<b>Home</b>');
  options()[0]!.click();
  expect(picked).toEqual([]);
  button.click();
  options()[1]!.click();
  expect(picked).toMatchObject([{ id: b.id, name: '<b>Home</b>' }]);
  expect([button.getAttribute('aria-expanded'), document.activeElement === button]).toEqual(['false', true]);
});

it('the name of an export holds the list and nothing a file name may not have', () => {
  const day = new Date().toISOString().slice(0, 10);
  expect(exportName('River Group', 'csv')).toBe(`opencart-River-Group-${day}.csv`);
  expect(exportName('งานช่าง ชั้น 2', 'json')).toBe(`opencart-งานช่าง-ชั้น-2-${day}.json`);
  expect(exportName('../a\\b:c*?"<>|\u202e.', 'csv')).toBe(`opencart-a-b-c-${day}.csv`);
  for (const n of [undefined, '', '???']) expect(exportName(n, 'csv')).toBe(`opencart-${day}.csv`);
});
