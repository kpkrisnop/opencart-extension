import 'fake-indexeddb/auto';
import { beforeEach, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { dbOf, saveItems } from '../src/lib/db';
import { MAIN } from '../src/lib/lists';
import { emptyExtracted } from '../src/lib/extracted';
import { toJSON } from '../src/lib/export';
import { importItems } from '../src/lib/import';
import { toItem } from '../src/lib/merge';
import type { SyncState } from '../src/sinks/sync';
import { saveWith } from './answers';
import { mountApp } from '../src/ui/app';
import { problems } from '../src/ui/sync';

const db = dbOf(MAIN);

const made = (addedBy: string) => toItem({ ...emptyExtracted(), name: 'Pipe', productId: '1', qty: 1 }, { site: 's', capturedFrom: 'item', adapterVersion: null, addedBy });
const until = (ok: () => unknown) => vi.waitFor(async () => { if (!(await ok())) throw new Error('not yet'); });
const q = (id: string) => document.querySelector<HTMLElement>('[data-testid="' + id + '"]')!;
beforeEach(async () => { fakeBrowser.reset(); await db.items.clear(); await db.deleted.clear(); });

it('a line keeps the name of who saved it first, and a line without a name stays without', async () => {
  await saveItems([made('Som')], {}, db);
  await saveWith([made('Dad')], 'add', db);
  expect(await db.items.toArray()).toMatchObject([{ addedBy: 'Som', qty: 2 }]);
  await db.items.clear();
  await saveItems([made('')], {}, db);
  await saveWith([made('Dad')], 'add', db);
  const [it] = await db.items.toArray();
  expect(it).not.toHaveProperty('addedBy');
  await db.items.clear();
  expect(await importItems(JSON.stringify([it, { ...it, id: 'x', addedBy: 'Som' }]), db)).toMatchObject({ added: 2, rejected: [] });
  expect(await db.items.get('x')).toMatchObject({ addedBy: 'Som' });
});

it('export and import keep who saw which price; a file without names is still read', async () => {
  const it = toItem({ ...emptyExtracted(), name: 'Pipe', productId: '1', qty: 1, price: 90 }, { site: 's', capturedFrom: 'item', adapterVersion: null, addedBy: 'Som' });
  const { priceBy, ...old } = { ...it, id: 'old', priceHistory: [{ price: 90, at: it.capturedAt }] };
  expect(await importItems(toJSON([it, old]), db)).toMatchObject({ added: 2, rejected: [] });
  expect(await db.items.get(it.id)).toEqual(it);
  expect(await db.items.get(it.id)).toMatchObject({ priceBy: 'Som', priceHistory: [{ price: 90, by: 'Som' }] });
  expect(await db.items.get('old')).toEqual(old);
});

it('the list shows who added a line, the state of the sync and its errors, and a delete records the row to trash', async () => {
  const it = made('Som');
  await db.items.put(it);
  const root = document.body.appendChild(document.createElement('div'));
  mountApp(root, { compact: false, list: MAIN });
  await until(() => q('row'));
  expect(q('row').textContent).toContain('added by Som');
  expect(q('sync').hidden).toBe(true);
  const st: SyncState = { cols: {}, missing: ['Qty'], failed: [{ id: 'a', name: '<b>x</b>', error: 'No.' }], error: 'Broken.' };
  await fakeBrowser.storage.local.set({ 'notionSync:ds': st, notion: { token: 'secret_abc', dataSourceId: 'ds' } });
  await until(() => q('sync-error').textContent?.includes('Broken.'));
  await until(() => q('sync-state').textContent?.includes('1 change waiting'));
  expect(q('sync-error').textContent).toBe(problems(st));
  expect(q('sync-error').textContent).toMatch(/"Qty".*1 item could not be synced.*"<b>x<\/b>": No\./);
  expect(root.textContent).not.toContain('secret');
  await fakeBrowser.storage.local.set({ 'notionSync:ds': { ...st, missing: [], failed: [], error: undefined } });
  await until(() => q('sync-error').hidden);
  q('row-check').click(); q('delete').click();
  expect(q('bulk').textContent).toContain('trash in Notion');
  q('confirm-delete').click();
  await until(async () => (await db.deleted.toArray()).length);
  expect(await db.deleted.where('ds').equals('ds').toArray()).toEqual([{ ds: 'ds', id: it.id }]);
  expect(await db.items.count()).toBe(0);
});
