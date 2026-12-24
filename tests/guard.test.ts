import { beforeEach, expect, it, vi } from 'vitest';
import { PROPERTIES } from '../src/sinks/rows';
import { NotionSim } from './notion-sim';
import { computer, go, line, type Computer } from './sync-client';

// When connecting would copy a list that belongs to another Notion database.
let notion: NotionSim, sales: string, workshop: string, c: Computer;
beforeEach(async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 23, 3), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  notion = new NotionSim();
  [sales, workshop] = [0, 1].map(() => notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id) as [string, string];
  vi.stubGlobal('fetch', notion.fetch);
  c = await computer();
  return () => { vi.useRealTimers(); vi.unstubAllGlobals(); };
});

const minutes = (n: number) => vi.setSystemTime(Date.now() + n * 60_000);

it('a list that was never connected, or is empty, is no reason to ask', async () => {
  await c.save(line('1'));
  expect(await c.m.fromElsewhere(workshop)).toBe(0);
  await c.remove('1');
  await c.connect(sales);
  await go(c.open());
  expect(await c.m.fromElsewhere(workshop)).toBe(0);
});

it('with several lists it asks before the first connection too, also when the others were removed', async () => {
  await c.save(line('1'), line('2'));
  const b = (await c.m.addList('B')).id;
  expect([await c.m.fromElsewhere(workshop), await c.m.fromElsewhere(), await c.m.of(b).fromElsewhere(workshop)]).toEqual([2, 0, 0]);
  await c.m.forgetList(b);
  expect((await c.m.getLists()).length).toBe(1);
  expect(await c.m.fromElsewhere(workshop)).toBe(2);
  await c.connect(workshop); // confirmed
  await go(c.open());
  await c.m.clearConfig();
  await c.save(line('3'));
  expect(await c.m.fromElsewhere(workshop)).toBe(0); // its last one
});

it('asks while connected, after Disconnect, after another key, and for a new database; not for the same one', async () => {
  await c.connect(sales);
  await go((await c.save(line('1'), line('2')))());
  const asks = async () => [await c.m.fromElsewhere(sales), await c.m.fromElsewhere(workshop), await c.m.fromElsewhere()];
  expect(await asks()).toEqual([0, 2, 2]);
  await c.m.setConfig({ token: 'another' });
  expect(await asks()).toEqual([0, 2, 2]);
  await c.m.clearConfig();
  expect(await asks()).toEqual([0, 2, 2]);
  await c.restart();
  expect(await asks()).toEqual([0, 2, 2]);
});

it('counts lines saved offline for the other database, which have no row there', async () => {
  await c.connect(sales);
  notion.offline = true;
  await go((await c.save(line('1')))());
  await c.m.clearConfig();
  expect(await c.m.db.rows.count()).toBe(0);
  expect(await c.m.fromElsewhere(workshop)).toBe(1);
});

it('on the way back to an earlier database it counts only what is new or changed for it', async () => {
  await c.connect(sales);
  await go((await c.save(line('1')))());
  await c.connect(workshop); // confirmed
  await go(c.open());
  const asks = async () => [await c.m.fromElsewhere(sales), await c.m.fromElsewhere(workshop)];
  expect(await asks()).toEqual([0, 0]);
  await go((await c.save(line('2')))());
  expect(await asks()).toEqual([1, 0]);
  await go((await c.edit('1', { notes: 'only for the workshop' }))());
  expect(await asks()).toEqual([2, 0]);
  await c.remove('1');
  expect(await asks()).toEqual([1, 0]);
});

it('does not ask when it comes back to the database it had last, also after an earlier switch, with items saved meanwhile, and before the first sync', async () => {
  await c.connect(sales);
  await go((await c.save(line('1')))());
  await c.connect(workshop);
  await c.m.clearConfig(); // before anything was synced with it
  await c.save(line('2'));
  expect(await c.m.fromElsewhere(workshop)).toBe(0);
  await c.connect(workshop);
  await go(c.open());
  await c.m.clearConfig();
  await c.restart();
  expect([await c.m.fromElsewhere(workshop), await c.m.fromElsewhere(sales), await c.m.fromElsewhere(), await c.m.databaseOf(c.m.MAIN)]).toEqual([0, 1, 2, 'OpenCart']);
});

it('1.6.1 was with another database after this version: that one counts as the last', async () => {
  await c.connect(sales);
  await go((await c.save(line('1')))());
  // Connected, synced and disconnected by 1.6.1, which stores only this.
  minutes(5);
  await c.local.set({ ['notionSync:' + workshop]: { cols: {}, missing: [], failed: [], tried: Date.now() } });
  await c.m.clearConfig();
  await c.save(line('2'));
  expect([await c.m.fromElsewhere(sales), await c.m.fromElsewhere(workshop)]).toEqual([1, 0]);
});
