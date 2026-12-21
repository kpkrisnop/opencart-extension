import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { IDBFactory } from 'fake-indexeddb';
import { vi } from 'vitest';
import { emptyExtracted } from '../src/lib/extracted';
import { toItem } from '../src/lib/merge';
import type { Item } from '../src/lib/schema';

/** One computer: its own database, extension storage and worker. restart() is Chrome stopping the worker and starting a new one. */
export async function computer(before: Record<string, unknown> = {}) {
  const disk = new IDBFactory();
  const stored = new Map<string, unknown>(Object.entries(structuredClone(before)));
  const local = {
    get: async (k: string | null) => structuredClone(k === null ? Object.fromEntries(stored) : stored.has(k) ? { [k]: stored.get(k) } : {}),
    set: async (o: object) => { for (const [k, v] of Object.entries(o)) stored.set(k, structuredClone(v)); },
    remove: async (k: string) => { stored.delete(k); },
  };
  const load = async () => {
    vi.resetModules();
    vi.doMock('wxt/browser', () => ({ browser: { storage: { local } } }));
    Dexie.dependencies.indexedDB = disk as any;
    const [db, sync, notion, choices] = await Promise.all([import('../src/lib/db'), import('../src/sinks/sync'), import('../src/sinks/notion'), import('../src/lib/choices')]);
    await db.db.open();
    vi.doUnmock('wxt/browser');
    return { ...db, ...sync, ...notion, ...choices };
  };
  let m = await load();
  const c = {
    stored,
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
    restart: async () => { m.db.close(); m = await load(); },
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

export const line = (id: string, o: Partial<Item> = {}): Item => ({ ...toItem({ ...emptyExtracted(), name: 'Item ' + id, price: 100, currency: 'THB', url: 'https://x.test/' + id, productId: id, variants: [{ name: null, value: 'Red' }], qty: 1, image: 'https://x.test/i.jpg' },
  { site: 's.test', capturedFrom: 'cart', adapterVersion: null, tags: ['desk'], project: 'Kitchen' }), id, ...o });
