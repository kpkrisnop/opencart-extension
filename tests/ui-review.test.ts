import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { dbOf, saveItems } from '../src/lib/db';
import { MAIN } from '../src/lib/lists';
import { toCSV } from '../src/lib/export';
import { emptyExtracted } from '../src/lib/extracted';
import { toItem } from '../src/lib/merge';
import { openItems, pageStart, watchTabsForOverlay } from '../src/lib/open-tabs';
import type { Item } from '../src/lib/schema';
import { mountApp } from '../src/ui/app';
import { saveWith } from './answers';
import { priceChange } from '../src/ui/logic';

const db = dbOf(MAIN);

// Regression tests for the ui review (docs/reviews/ui.md).
const mk = (n: string, o: Partial<Item> = {}): Item => ({ ...toItem({ ...emptyExtracted(), name: 'Item ' + n, price: 10, currency: 'THB', url: 'https://x.test/' + n, productId: n, qty: 1 }, { site: 's', capturedFrom: 'item', adapterVersion: null }), id: n, ...o });
const until = (ok: () => unknown) => vi.waitFor(async () => { if (!(await ok())) throw new Error('not yet'); });
const tick = () => new Promise((r) => setTimeout(r, 60));

describe('list page', () => {
  let root: HTMLElement;
  const q = <T extends HTMLElement = HTMLInputElement>(id: string, at: ParentNode = root) => at.querySelector<T>(`[data-testid="${id}"]`)!;
  const rows = () => [...root.querySelectorAll<HTMLElement>('[data-testid="row"]')];
  const row = (id: string) => root.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
  const set = (el: HTMLInputElement | HTMLSelectElement, v: string, ev = 'change') => { el.value = v; el.dispatchEvent(new Event(ev, { bubbles: true })); };
  const start = async (items: Item[]) => {
    await db.items.bulkPut(items);
    mountApp(root, { compact: false, list: MAIN });
    await until(() => rows().length === items.length);
  };
  beforeEach(async () => {
    fakeBrowser.reset();
    await db.items.clear();
    root = document.createElement('div');
    document.body.replaceChildren(root);
  });
  afterEach(() => vi.restoreAllMocks());

  it('keeps text typed in the editor when the list changes, a filter is typed or a row is ticked', async () => {
    await start([mk('a'), mk('b')]);
    q('row-name', row('a')).click();
    q('edit-notes').value = 'measure the shelf first';
    q('edit-notes').focus();
    await saveItems([mk('c')], {}, db);
    await until(() => rows().length === 3);
    expect(q('edit-notes').value).toBe('measure the shelf first');
    expect(document.activeElement).toBe(q('edit-notes'));
    q('row-check', row('b')).click();
    set(q('search'), 'zzz', 'input');
    set(q('search'), '', 'input');
    expect(q('edit-notes').value).toBe('measure the shelf first');
    q('row-name', row('b')).click();
    q('row-name', row('a')).click();
    expect(q('edit-notes').value).toBe('measure the shelf first');
  });

  it('editor saves only the fields that were changed', async () => {
    await start([mk('a', { tags: ['x'] })]);
    q('row-name', row('a')).click();
    q('edit-notes').value = 'note';
    await saveWith([mk('a', { qty: 5, capturedFrom: 'cart' })], 'update', db); // a cart save while the editor is open
    await until(() => row('a').textContent!.includes('×5'));
    q('edit-save').click();
    await until(async () => (await db.items.get('a'))!.notes === 'note');
    expect(await db.items.get('a')).toMatchObject({ qty: 5, status: 'in-cart', tags: ['x'] });
  });

  it('an empty or invalid quantity is refused, not saved as 1', async () => {
    await start([mk('a', { qty: 4 })]);
    for (const bad of ['', '0', '2.5']) {
      if (!q('editor')) q('row-name', row('a')).click();
      q('edit-qty').value = bad;
      q('edit-save').click();
      await tick();
      expect((await db.items.get('a'))!.qty).toBe(4);
      expect(q('editor')).toBeTruthy();
    }
  });

  it('says so when the edited item was deleted meanwhile', async () => {
    await start([mk('a')]);
    q('row-name', row('a')).click();
    q('edit-notes').value = 'x';
    const save = q('edit-save');
    await db.items.delete('a');
    save.click();
    await until(() => q('notice').textContent);
    expect(q('notice').textContent).not.toBe('Saved.');
    expect(await db.items.count()).toBe(0);
  });

  it('a save from the popup during a bulk edit is not overwritten', async () => {
    await start([mk('a')]);
    q('row-check', row('a')).click();
    q('bulk-tag').value = 'desk';
    q('bulk-add-tag').click();
    await saveWith([mk('a', { price: 7 })], 'replace', db);
    await until(async () => (await db.items.get('a'))!.tags.includes('desk'));
    await tick();
    expect(await db.items.get('a')).toMatchObject({ price: 7, tags: ['desk'] });
  });

  it('a failed write is reported and the row shows the stored status again', async () => {
    await start([mk('a')]);
    vi.spyOn(db.items, 'bulkPut').mockRejectedValue(new Error('disk full'));
    set(q('row-status', row('a')), 'bought');
    await until(() => q('notice').textContent!.includes('disk full'));
    expect(q('row-status', row('a')).value).toBe('want');
  });

  it('bulk tag: typed text survives a list change, and commas separate tags as in the popup and editor', async () => {
    await start([mk('a')]);
    q('row-check', row('a')).click();
    q('bulk-tag').value = 'desk, gift';
    await saveItems([mk('b')], {}, db);
    await until(() => rows().length === 2);
    expect(q('bulk-tag').value).toBe('desk, gift');
    q('bulk-add-tag').click();
    await until(async () => (await db.items.get('a'))!.tags.length);
    expect((await db.items.get('a'))!.tags).toEqual(['desk', 'gift']);
    await until(() => q('bulk-tag').value === '');
  });

  it('a filter whose value no longer exists is cleared, not applied while the box says "All tags"', async () => {
    await start([mk('a', { tags: ['old'] }), mk('b')]);
    // The tag filter is a picker now: type the name, press Enter.
    const tagFilter = q('filter-tag');
    tagFilter.focus();
    tagFilter.value = 'old';
    tagFilter.dispatchEvent(new Event('input', { bubbles: true }));
    tagFilter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(rows()).toHaveLength(1);
    q('row-check', row('a')).click();
    q('bulk-tag').value = 'old';
    q('bulk-remove-tag').click();
    await until(async () => !(await db.items.get('a'))!.tags.length);
    await tick();
    expect(q('filter-tag').closest('.pk-box')!.querySelector('.chip')).toBeNull();
    expect(rows()).toHaveLength(2);
  });

  it('counts only items with a link when opening tabs, and does not link an item without one', async () => {
    await start([mk('a'), mk('b', { url: '' })]);
    expect(row('b').querySelector('a')).toBeNull();
    q('select-all').click();
    q('open-selected').click();
    expect(q('notice').textContent).toMatch(/^Opening 1 tab /);
    expect(q('notice').textContent).toContain('1 without a link');
  });

  it('the cart total says when a price is missing', async () => {
    await start([mk('a', { status: 'in-cart' }), mk('b', { status: 'in-cart', price: null })]);
    expect(q('finding').textContent).toContain('1 without a price');
  });
});

describe('values', () => {
  it('CSV: page text cannot run as a formula, numbers stay numbers', () => {
    const csv = toCSV([mk('a', { name: '=HYPERLINK("http://evil.test","x")', seller: '@SUM(A1)', notes: '-1+1', variants: [{ name: null, value: '+cmd' }], price: 5 })]);
    expect(csv).toContain(`"'=HYPERLINK(""http://evil.test"",""x"")"`);
    for (const s of [",'@SUM(A1)", ",'-1+1", ",'+cmd", ',5,THB']) expect(csv).toContain(s);
  });
  it('a price in another currency is not a price drop', () => {
    const at = '2026-01-01T00:00:00Z';
    expect(priceChange(mk('a', { currency: 'USD', priceHistory: [{ price: 350, currency: 'THB', at }, { price: 10, currency: 'USD', at }] }))).toBeNull();
    expect(priceChange(mk('a', { currency: 'USD', priceHistory: [{ price: 350, currency: 'THB', at }, { price: 10, currency: 'USD', at }, { price: 8, currency: 'USD', at }] }))).toEqual({ from: 10, to: 8, diff: -2 });
  });
});

describe('open in tabs', () => {
  type Doc = { id: string; start?: number };
  let cards: [tab: number, doc: string, qty: number][], tabs: Record<number, { status: string; doc?: Doc | 'error' }>, next: number, create: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    fakeBrowser.reset();
    cards = []; tabs = {}; next = 1;
    (fakeBrowser as any).scripting = { executeScript: vi.fn(async ({ target, func, args }: any) => {
      const doc = tabs[target.tabId]?.doc;
      if (!doc) throw new Error('Cannot access contents of the page.');
      if (doc === 'error') throw new Error('Frame with ID 0 is showing error page');
      if (func === pageStart) return [{ documentId: doc.id, result: doc.start ?? Date.now() - 20 }];
      if (target.documentIds[0] !== doc.id) throw new Error('No document with id');
      cards.push([target.tabId, doc.id, args[0].qty]);
      return [];
    }) };
    create = vi.spyOn(fakeBrowser.tabs, 'create').mockImplementation((async ({ url }: { url: string }) => {
      if (url.includes('bad')) throw new Error('Invalid url');
      tabs[next] = { status: 'loading' };
      return { id: next++, url };
    }) as any);
    vi.spyOn(fakeBrowser.tabs, 'get').mockImplementation((async (id: number) => ({ id, status: tabs[id]!.status })) as any);
    // Chrome returns a copy; the fake returns its own object.
    const get = fakeBrowser.storage.session.get.bind(fakeBrowser.storage.session);
    vi.spyOn(fakeBrowser.storage.session, 'get').mockImplementation((async (k: string) => structuredClone(await get(k))) as any);
    watchTabsForOverlay();
    return () => vi.restoreAllMocks();
  });
  /** What Chrome reports when a page comes, and when all of it is there. */
  const event = async (id: number, info: object) => { await (fakeBrowser.tabs.onUpdated as any).trigger(id, info, {}); await tick(); };
  const comes = (id: number, doc: Doc | 'error') => { tabs[id] = { status: 'loading', doc }; return event(id, { status: 'loading', url: 'x' }); };
  const complete = (id: number) => { tabs[id]!.status = 'complete'; return event(id, { status: 'complete' }); };
  const waiting = async () => Object.keys(await fakeBrowser.storage.session.get(null)).filter((k) => k.startsWith('overlay:'));
  const later = () => Date.now() + 3000;

  it('each page gets its own card as soon as it is there, once', async () => {
    await openItems([mk('a', { qty: 2 }), mk('b', { qty: 3 })]);
    await Promise.all([comes(1, { id: 'A' }), comes(2, { id: 'B' })]);
    expect(cards.sort()).toEqual([[1, 'A', 2], [2, 'B', 3]]); // nothing was complete yet
    await Promise.all([complete(1), complete(2)]);
    expect(await waiting()).toEqual([]);
    await comes(1, { id: 'C', start: later() });
    expect(cards).toHaveLength(2);
  });
  it('pressing Open twice keeps the cards of both runs', async () => {
    await Promise.all([openItems([mk('a')]), openItems([mk('b')])]);
    await comes(1, { id: 'A' }); await comes(2, { id: 'B' });
    expect(cards.map(([id]) => id)).toEqual([1, 2]);
  });
  it('one link Chrome refuses does not stop the others', async () => {
    await openItems([mk('a'), mk('bad'), mk('c')]);
    await comes(1, { id: 'A' }); await comes(2, { id: 'C' });
    expect(cards.map(([id]) => id)).toEqual([1, 2]);
  });
  it('the card does not go to a page the person chose', async () => {
    for (const [n, before, chosen] of [
      [1, { id: 'A' }, { id: 'link', start: later() }],
      [2, null, { id: 'typed while the shop did not answer', start: later() }],
      [3, 'error', { id: 'typed after an error page', start: later() }],
      [4, 'error', { id: 'the page itself, reloaded' }],
    ] as const) {
      await openItems([mk('a')]);
      if (before) await comes(n, before);
      const had = cards.length;
      await comes(n, chosen);
      await complete(n);
      expect(cards.length, chosen.id).toBe(had);
      expect(await waiting(), chosen.id).toEqual([]);
    }
  });
  it('a page that replaces itself at once gets the card, one that does it later does not', async () => {
    await openItems([mk('a'), mk('b')]);
    const run = (fakeBrowser as any).scripting.executeScript, real = run.getMockImplementation();
    // Gone before the card came.
    run.mockImplementation(async (o: any) => {
      const r = await real(o);
      if (o.func === pageStart && r[0].documentId === 'A') tabs[1]!.doc = { id: 'A2', start: Date.now() + 40 };
      return r;
    });
    await comes(1, { id: 'A' });
    await comes(2, { id: 'B' });
    await comes(2, { id: 'B2', start: later() });
    expect(cards.map(([, doc]) => doc)).toEqual(['A2', 'B']);
  });
  it('while the first page still arrives, the page after it gets nothing', async () => {
    await openItems([mk('a')]);
    const run = (fakeBrowser as any).scripting.executeScript, real = run.getMockImplementation();
    let gone!: (e: Error) => void;
    run.mockImplementation((o: any) => (o.func !== pageStart && tabs[1]!.doc !== 'error' && (tabs[1]!.doc as Doc).id === 'A' ? new Promise((_, no) => { gone = no; }) : real(o)));
    await comes(1, { id: 'A' });
    const next = comes(1, { id: 'chosen', start: later() });
    gone(new Error('Frame with ID 0 was removed.'));
    await next;
    expect(cards).toEqual([]);
    expect(await waiting()).toEqual([]);
  });
  it('a page starts when it is shown, also when Chrome loaded it ahead of the click', () => {
    const now = Date.now() - performance.now();
    expect(Math.abs(pageStart() - now)).toBeLessThan(20);
    performance.getEntriesByType = (() => [{ activationStart: 5000 }]) as any;
    try { expect(Math.abs(pageStart() - now - 5000)).toBeLessThan(20); } finally { delete (performance as any).getEntriesByType; }
  });
  it('a page that goes away between the look and the card does not pass the card on', async () => {
    await openItems([mk('a')]);
    const run = (fakeBrowser as any).scripting.executeScript, real = run.getMockImplementation();
    run.mockImplementation(async (o: any) => {
      const r = await real(o);
      if (o.func === pageStart && r[0].documentId === 'A') tabs[1]!.doc = { id: 'chosen', start: later() };
      return r;
    });
    await comes(1, { id: 'A' });
    expect(cards).toEqual([]);
    expect(await waiting()).toEqual([]);
  });
  it('a failure after the tab was opened costs only the card; a refused tab is reported for a single link', async () => {
    vi.spyOn(fakeBrowser.storage.session, 'set').mockRejectedValue(new Error('quota'));
    await openItems([mk('a')], 'front');
    expect(create).toHaveBeenCalledTimes(1);
    await expect(openItems([mk('bad')], 'front')).rejects.toThrow('did not open');
    await expect(openItems([], 'front')).rejects.toThrow('did not open'); // the line was deleted meanwhile
    await openItems([mk('bad')]);
  });
});
