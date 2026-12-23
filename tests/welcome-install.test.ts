import 'fake-indexeddb/auto';
import { beforeEach, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import background from '../src/entrypoints/background';

beforeEach(() => fakeBrowser.reset());

it.each([['install', 1], ['update', 0], ['chrome_update', 0]] as const)('the welcome page after "%s": %i', async (reason, n) => {
  const create = vi.spyOn(fakeBrowser.tabs, 'create');
  create.mockClear();
  vi.spyOn(fakeBrowser.storage.local, 'setAccessLevel').mockImplementation(async () => {}); // the fake has none
  background.main();
  await fakeBrowser.runtime.onInstalled.trigger({ reason } as any);
  expect(create).toHaveBeenCalledTimes(n);
  if (n) expect(create.mock.calls[0]![0].url).toMatch(/\/welcome\.html$/);
});
