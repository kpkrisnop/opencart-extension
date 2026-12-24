import { beforeEach, expect, it, vi } from 'vitest';
import { PROPERTIES } from '../src/sinks/rows';
import { NotionSim } from './notion-sim';
import { computer, go, line } from './sync-client';

let notion: NotionSim;
beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 23, 3, 0, 10), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  notion = new NotionSim();
  vi.stubGlobal('fetch', notion.fetch);
  return () => { vi.useRealTimers(); vi.unstubAllGlobals(); };
});

it('someone with one list causes exactly the requests of 1.6.1', async () => {
  const c = await computer(), ds = notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id, counts: Record<string, number> = {};
  const count = async (what: string, run: () => Promise<unknown>) => { notion.calls.length = 0; await run(); await vi.advanceTimersByTimeAsync(20_000); counts[what] = notion.calls.length; };
  await c.connect(ds);
  await count('first sync of 3 items', async () => go((await c.save(line('1'), line('2'), line('3')))()));
  await count('an edit', async () => go((await c.edit('1', { notes: 'x' }))()));
  await count('a new item', async () => go((await c.save(line('4')))()));
  await count('a delete', async () => { await c.remove('2'); await go(c.m.requestSync()); });
  await count('10 minutes of an open list', async () => { for (let i = 0; i < 10; i++) { vi.setSystemTime(Date.now() + 60_000); await go(c.m.requestSync({ maxAge: 50_000 })); } });
  await count('opening the list', async () => { vi.setSystemTime(Date.now() + 60_000); await go(c.m.requestSync({ full: true, maxAge: 10_000 })); });
  await count('after a restart', async () => { await c.restart(); vi.setSystemTime(Date.now() + 60_000); await go(c.m.requestSync({ full: true, maxAge: 10_000 })); });
  // Measured with the same steps on the code of 1.6.1 (45410be).
  expect(counts).toEqual({ 'first sync of 3 items': 9, 'an edit': 4, 'a new item': 4, 'a delete': 4, '10 minutes of an open list': 22, 'opening the list': 3, 'after a restart': 3 });
});
