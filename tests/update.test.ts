import { beforeEach, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { ListId } from '../src/lib/lists';

// New pages with the worker of an older build: Chrome does that after the folder was replaced.
vi.mock('../src/lib/build', () => ({ BUILD_ID: 'build-2', RESTART_TRIED: 'restartTried' }));
const B = 'b1' as ListId, MAIN = 'main' as ListId;
let worker: string | null | Error, heard: any[];
const reload = vi.fn();
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
beforeEach(() => {
  vi.resetModules(); // each page asks once
  fakeBrowser.reset();
  document.body.replaceChildren();
  heard = [];
  reload.mockClear();
  vi.spyOn(fakeBrowser.runtime, 'sendMessage').mockImplementation((async (m: any) => {
    heard.push(m);
    if (worker instanceof Error) throw worker;
    return m.type === 'version' ? worker : { synced: 5, waiting: 0 };
  }) as any);
  (fakeBrowser.runtime as any).reload = reload;
  return () => vi.restoreAllMocks();
});
const page = async () => { const [m, u, c] = await Promise.all([import('../src/lib/messages'), import('../src/ui/update'), import('../src/ui/connect')]); return { ...m, ...u, ...c }; };

it.each([['1.6.1', null], ['another build of the same version', 'build-1']])('the worker of %s hears nothing about another list, and nobody is told that it synced', async (_n, id) => {
  worker = id;
  const p = await page();
  expect(await p.send({ type: 'sync', list: B, full: true })).toEqual({ error: p.RESTART_FIRST });
  expect(await p.send({ type: 'open-items', list: B, ids: ['x'] })).toEqual({ error: p.RESTART_FIRST });
  await expect(p.syncAll(B)).rejects.toThrow('must be restarted');
  expect(await p.send({ type: 'sync', list: MAIN })).toEqual({ synced: 5, waiting: 0 });
  expect(heard).toEqual([{ type: 'version' }, { type: 'sync', list: MAIN }]);
});

it('before an old worker syncs the first list, a clash is settled: it would send that list into the database of the other', async () => {
  worker = null;
  await fakeBrowser.storage.local.set({ lists: [{ id: 'b1', name: 'B', color: 'purple' }], notion: { token: 'k', dataSourceId: 'dsb' }, 'notion:b1': { token: 'k', dataSourceId: 'dsb' } });
  const p = await page();
  await p.send({ type: 'sync', list: MAIN });
  expect(await fakeBrowser.storage.local.get(['notion', 'notionStopped'])).toEqual({ notion: { token: 'k' }, notionStopped: { ds: 'dsb', list: 'b1', name: 'B' } });
});

it('one restart per build, on a click; then the steps by hand', async () => {
  worker = null;
  await (await page()).mountUpdate();
  expect(q('update')!.textContent).toContain('Update is ready');
  expect(reload).not.toHaveBeenCalled();
  q('restart')!.click();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  document.body.replaceChildren();
  vi.resetModules();
  await (await page()).mountUpdate();
  expect(q('update')!.textContent).toContain('The restart did not help');
  const open = vi.spyOn(fakeBrowser.tabs, 'create');
  q('restart')!.click();
  expect(open).toHaveBeenCalledWith({ url: 'chrome://extensions/' });
  expect(reload).toHaveBeenCalledTimes(1);
  // A later build may try again.
  await fakeBrowser.storage.local.set({ restartTried: 'build-1' });
  document.body.replaceChildren();
  vi.resetModules();
  await (await page()).mountUpdate();
  expect(q('update')!.textContent).toContain('Update is ready');
});

it('the worker of the build that was tried forgets the try, so that the same build can be installed again later', async () => {
  vi.spyOn(fakeBrowser.storage.local, 'setAccessLevel').mockImplementation(async () => {}); // the fake has none
  const start = async () => { vi.resetModules(); (await import('../src/entrypoints/background')).default.main(); await new Promise((r) => setTimeout(r, 20)); return (await fakeBrowser.storage.local.get('restartTried')).restartTried; };
  await fakeBrowser.storage.local.set({ restartTried: 'build-3' });
  expect(await start()).toBe('build-3'); // a try for another build: this one is still the old worker
  await fakeBrowser.storage.local.set({ restartTried: 'build-2' });
  expect(await start()).toBeUndefined();
});

it('shows nothing with the worker of the same build, or when it gives no answer', async () => {
  for (worker of ['build-2', new Error('no receiver')]) {
    vi.resetModules();
    const p = await page();
    await p.mountUpdate();
    expect(q('update')).toBeNull();
    if (worker === 'build-2') expect(await p.send({ type: 'sync', list: B })).toEqual({ synced: 5, waiting: 0 });
  }
});
