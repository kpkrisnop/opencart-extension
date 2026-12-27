import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { IDBFactory } from 'fake-indexeddb';
import { vi } from 'vitest';
import { emptyExtracted } from '../src/lib/extracted';
import { toItem } from '../src/lib/merge';
import type { ListId } from '../src/lib/lists';
import type { Item } from '../src/lib/schema';
import type { NotionConfig } from '../src/sinks/notion';
import type { SyncRequest } from '../src/sinks/sync';

/** One computer: its own database, extension storage and worker. restart() is Chrome stopping the worker and starting a new one.
 *  without: a column it does not know, as an older OpenCart. */
export async function computer(before: Record<string, unknown> = {}, without?: string) {
  const disk = new IDBFactory();
  const stored = new Map<string, unknown>(Object.entries(structuredClone(before)));
  const local = {
    get: async (k: string | string[] | null) => structuredClone(Object.fromEntries([...stored].filter(([name]) => k === null || [k].flat().includes(name)))),
    set: async (o: object) => { for (const [k, v] of Object.entries(o)) stored.set(k, structuredClone(v)); },
    remove: async (k: string | string[]) => { for (const name of [k].flat()) stored.delete(name); },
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
    vi.doMock('wxt/browser', () => ({ browser: { storage: { local: mine }, alarms: { create: async (name: string, info: object) => { alarms.set(name, info); } }, runtime: { sendMessage: async (m: object) => outside.page(m) }, action: { setBadgeText: async ({ text }: { text: string }) => { outside.badge = text; }, setBadgeBackgroundColor: async () => {} } } }));
    Dexie.dependencies.indexedDB = disk as any;
    const [db, sync, notion, choices, names, files, lists, moving, removing, transfers, keys, before] = await Promise.all([import('../src/lib/db'), import('../src/sinks/sync'), import('../src/sinks/notion'), import('../src/lib/choices'), import('../src/lib/names'), import('../src/lib/import'), import('../src/lib/lists'), import('../src/lib/move'), import('../src/sinks/remove'), import('../src/sinks/transfer'), import('../src/sinks/keys'), import('./move-1.7.0')]);
    if (without) {
      const { FIELDS, PROPERTIES } = await import('../src/sinks/rows');
      FIELDS.splice(FIELDS.findIndex((f) => f.column === without), 1);
      delete PROPERTIES[without];
    }
    /** The program as one list uses it. */
    const used = new Set<ListId>();
    const of = (list: ListId) => {
      const own = db.dbOf(list);
      used.add(list);
      return {
        db: own,
        saveItems: (items: Item[]) => db.saveItems(items, own),
        deleteItems: (ids: string[], ds?: string | null, by?: string) => db.deleteItems(ids, ds, own, by),
        importItems: (text: string) => files.importItems(text, own),
        countUnnamed: () => names.countUnnamed(list),
        nameItems: (name: string) => names.nameItems(name, list),
        waiting: (ds: string) => sync.waiting(list, ds),
        fromElsewhere: (ds?: string, made?: boolean) => sync.fromElsewhere(list, ds, made),
        usedBy: (ds: string) => sync.usedBy(list, ds),
        startOver: (ds: string) => sync.startOver(list, ds),
        requestSync: (req: SyncRequest = {}) => sync.requestSync(list, req),
        getConfig: () => notion.getConfig(list),
        setConfig: (c: NotionConfig) => notion.setConfig(list, c),
        /** Disconnect. */
        clearConfig: () => keys.leaveKey(list),
        setDatabase: (c: Parameters<typeof notion.setDatabase>[1]) => notion.setDatabase(list, c),
        getStop: () => notion.getStop(list),
        getNotionColors: () => choices.getNotionColors(list),
        setNotionColors: (c: Parameters<typeof choices.setNotionColors>[1]) => choices.setNotionColors(list, c),
      };
    };
    await db.dbOf(lists.MAIN).open();
    vi.doUnmock('wxt/browser');
    return { ...db, ...sync, ...notion, ...choices, ...lists, ...moving, ...removing, ...transfers, ...keys, moveItems170: before.moveItems, alsoOn: files.alsoOn, ...of(lists.MAIN), of, requestOf: sync.requestSync, closeAll: () => used.forEach((list) => db.dbOf(list).close()) };
  };
  /** What an open page answers to the worker, and what is written on the button of OpenCart. */
  const outside = { page: async (_m: object): Promise<unknown> => { throw new Error('Receiving end does not exist.'); }, badge: '' };
  let m = await load();
  /** What is done with one list. */
  const on = (list: ListId = m.MAIN) => {
    const own = () => m.of(list);
    return {
      items: async (): Promise<Item[]> => own().db.items.orderBy('id').toArray(),
      item: (id: string) => own().db.items.get(id),
      state: async () => m.getState((await own().getConfig())!.dataSourceId!),
      waiting: async () => own().waiting((await own().getConfig())!.dataSourceId!),
      connect: async (ds: string, token = 'test_token_1234') => { await own().startOver(ds); await own().setDatabase({ token, dataSourceId: ds, databaseName: 'OpenCart' }); },
      /** As the list does it: write, then tell the worker. */
      edit: async (id: string, change: Partial<Item>) => {
        await own().db.items.update(id, { ...change, updatedAt: new Date().toISOString() });
        await own().db.items.get(id);
        return () => own().requestSync({ ids: [id] });
      },
      save: async (...items: Item[]) => { await own().db.items.bulkPut(items); return () => own().requestSync({ ids: items.map((i) => i.id) }); },
      remove: async (...ids: string[]) => own().deleteItems(ids, (await own().getConfig())?.dataSourceId),
      /** As the page does it. Gives the mark for Undo. */
      del: async (...ids: string[]) => { const by = 'del' + Math.random(), cfg = await own().getConfig(); await own().deleteItems(ids, cfg?.token ? cfg.dataSourceId : null, by); return by; },
      /** Opening the list, or Refresh. */
      open: () => own().requestSync({ full: true }),
    };
  };
  const c = {
    outside, stored, local, alarms, on,
    get m() { return m; },
    /** A message to the worker, with any list id. */
    request: (list: ListId, ids: string[]) => m.requestOf(list, { ids }),
    db: (list: ListId) => m.dbOf(list),
    databases: async () => (await disk.databases()).map((d) => d.name),
    ...on(),
    restart: async () => { kill(); m.closeAll(); m = await load(); },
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
/** One with something in every field. */
export const full = (id: string, o: Partial<Item> = {}) => line(id, { notes: 'mine', tags: ['t1', 't2'], project: 'P', status: 'in-cart', qty: 4, aliases: ['x'], addedBy: 'Nid', priceBy: 'Som', specs: { a: 'b' }, adapterVersion: '4',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-03T00:00:00.000Z',
  priceHistory: [{ price: 90, currency: 'THB', at: '2026-01-01T00:00:00.000Z', by: 'Nid' }, { price: 100, currency: 'THB', at: '2026-01-02T00:00:00.000Z', by: 'Som' }], ...o });

/** A line whose price was seen again. OpenCart makes a new line for that; an older version on another computer still changes the old one. */
export function seenAgain(old: Item, price: number | null, by = ''): Item {
  if (price === null) return old;
  const at = new Date().toISOString(), { priceBy: _, ...rest } = old;
  return { ...rest, price, ...(by && { priceBy: by }), updatedAt: at, priceHistory: [...old.priceHistory, { price, currency: old.currency, at, ...(by && { by }) }] };
}

/** Every step of a move passes the extension storage or a transaction, so stopping at the n-th stops it between any two writes. */
export const stopAt = (c: Computer, n: number, ...lists: ListId[]) => {
  const real = { get: c.local.get, set: c.local.set, remove: c.local.remove };
  let calls = 0;
  for (const k of ['get', 'set', 'remove'] as const) (c.local as any)[k] = (x: any) => (++calls > n ? new Promise(() => {}) : (real[k] as any)(x));
  // The databases of a stopped worker are closed, so they need no way back.
  for (const l of lists) { const db = c.db(l) as any, run = db.transaction.bind(db); db.transaction = (...a: any[]) => (++calls > n ? new Promise(() => {}) : run(...a)); }
  return () => { Object.assign(c.local, real); return calls; };
};
export const turns = async (n = 90) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
