import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { IDBFactory } from 'fake-indexeddb';
import { vi } from 'vitest';
import { emptyExtracted } from '../src/lib/extracted';
import { toItem } from '../src/lib/merge';
import type { Item } from '../src/lib/schema';

/** One computer: its own database, extension storage and worker. restart() is Chrome stopping the worker and starting a new one.
 *  without: a column it does not know, as an older OpenCart. */
export async function computer(before: Record<string, unknown> = {}, without?: string) {
  const disk = new IDBFactory();
  const stored = new Map<string, unknown>(Object.entries(structuredClone(before)));
  const local = {
    get: async (k: string | string[] | null) => structuredClone(Object.fromEntries([...stored].filter(([name]) => k === null || [k].flat().includes(name)))),
    set: async (o: object) => { for (const [k, v] of Object.entries(o)) stored.set(k, structuredClone(v)); },
    remove: async (k: string) => { stored.delete(k); },
  };
  const alarms = new Map<string, object>();
  let kill = () => {};
  const load = async () => {
    vi.resetModules();
    // A stopped worker does nothing any more: its storage never answers, and every request asks the storage first.
    let alive = true;
    kill = () => { alive = false; };
    const live = (k: 'get' | 'set' | 'remove') => (x: any) => (alive ? (local[k] as any)(x) : new Promise(() => {}));
    const mine = { get: live('get'), set: live('set'), remove: live('remove') };
    vi.doMock('wxt/browser', () => ({ browser: { storage: { local: mine }, alarms: { create: async (name: string, info: object) => { alarms.set(name, info); } } } }));
    Dexie.dependencies.indexedDB = disk as any;
    const [db, sync, notion, choices, names, files] = await Promise.all([import('../src/lib/db'), import('../src/sinks/sync'), import('../src/sinks/notion'), import('../src/lib/choices'), import('../src/lib/names'), import('../src/lib/import')]);
    if (without) {
      const { FIELDS, PROPERTIES } = await import('../src/sinks/rows');
      FIELDS.splice(FIELDS.findIndex((f) => f.column === without), 1);
      delete PROPERTIES[without];
    }
    await db.db.open();
    vi.doUnmock('wxt/browser');
    return { ...db, ...sync, ...notion, ...choices, ...names, ...files };
  };
  let m = await load();
  const c = {
    stored, local, alarms,
    get m() { return m; },
    items: async (): Promise<Item[]> => m.db.items.orderBy('id').toArray(),
    item: (id: string) => m.db.items.get(id),
    state: async () => m.getState((await m.getConfig())!.dataSourceId!),
    waiting: async () => m.waiting((await m.getConfig())!.dataSourceId!),
    connect: async (ds: string, token = 'test_token_1234') => { await m.startOver(ds); await m.setConfig({ token, dataSourceId: ds, databaseName: 'OpenCart' }); },
    /** As the list does it: write, then tell the worker. */
    edit: async (id: string, change: Partial<Item>) => {
      await m.db.items.update(id, { ...change, updatedAt: new Date().toISOString() });
      await m.db.items.get(id);
      return () => m.requestSync({ ids: [id] });
    },
    save: async (...items: Item[]) => { await m.db.items.bulkPut(items); return () => m.requestSync({ ids: items.map((i) => i.id) }); },
    remove: async (...ids: string[]) => m.deleteItems(ids, (await m.getConfig())?.dataSourceId),
    /** Opening the list, or Refresh. */
    open: () => m.requestSync({ full: true }),
    restart: async () => { kill(); m.db.close(); m = await load(); },
  };
  return c;
}
export type Computer = Awaited<ReturnType<typeof computer>>;

/** Run a promise to its end on fake time. */
export async function go<T>(p: Promise<T>): Promise<T> {
  let done = false;
  const q = p.finally(() => { done = true; });
  q.catch(() => {});
  while (!done) await vi.advanceTimersByTimeAsync(50);
  return q;
}

/** The same computer after the update: its stored copies do not have the column. */
export async function updated(old: Computer) {
  const a = await computer(Object.fromEntries(old.stored));
  await a.m.db.items.bulkPut(await old.items());
  await a.m.db.rows.bulkPut(await old.m.db.rows.toArray());
  return a;
}

export const line = (id: string, o: Partial<Item> = {}): Item => ({ ...toItem({ ...emptyExtracted(), name: 'Item ' + id, price: 100, currency: 'THB', url: 'https://x.test/' + id, productId: id, variants: [{ name: null, value: 'Red' }], qty: 1, image: 'https://x.test/i.jpg' },
  { site: 's.test', capturedFrom: 'cart', adapterVersion: null, tags: ['desk'], project: 'Kitchen' }), id, ...o });
