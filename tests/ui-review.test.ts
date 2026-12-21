import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { db, saveItems } from '../src/lib/db';
import { toCSV } from '../src/lib/export';
import { emptyExtracted } from '../src/lib/extracted';
import { toItem } from '../src/lib/merge';
import { openItems, watchTabsForOverlay } from '../src/lib/open-tabs';
import type { Item } from '../src/lib/schema';
import { mountApp } from '../src/ui/app';
import { priceChange } from '../src/ui/logic';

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
    mountApp(root, { compact: false });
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
    await saveItems([mk('c')]);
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
    await saveItems([mk('a', { qty: 5, capturedFrom: 'cart', tags: ['new'] })], 'replace'); // a cart save while the editor is open
    await until(() => row('a').textContent!.includes('×5'));
    q('edit-save').click();
    await until(async () => (await db.items.get('a'))!.notes === 'note');
    expect(await db.items.get('a')).toMatchObject({ qty: 5, tags: ['x', 'new'] });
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
    await saveItems([mk('a', { price: 7 })], 'replace');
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
    await saveItems([mk('b')]);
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
  let inject: ReturnType<typeof vi.fn>, status: Record<number, string>, next: number;
  const shown = () => inject.mock.calls.map(([c]) => [c.target.tabId, c.args[0].qty]);
  beforeEach(() => {
    fakeBrowser.reset();
    status = {}; next = 1;
    inject = vi.fn(async () => []);
    (fakeBrowser as any).scripting = { executeScript: inject };
    vi.spyOn(fakeBrowser.tabs, 'create').mockImplementation((async ({ url }: { url: string }) => {
      if (url.includes('bad')) throw new Error('Invalid url');
      const id = next++; status[id] = 'loading'; return { id, url };
    }) as any);
    vi.spyOn(fakeBrowser.tabs, 'get').mockImplementation((async (id: number) => ({ id, status: status[id] })) as any);
    // Chrome returns a copy; the fake returns its own object.
    const get = fakeBrowser.storage.session.get.bind(fakeBrowser.storage.session);
    vi.spyOn(fakeBrowser.storage.session, 'get').mockImplementation((async (k: string) => structuredClone(await get(k))) as any);
    return () => vi.restoreAllMocks();
  });
  const complete = (id: number) => { status[id] = 'complete'; return (fakeBrowser.tabs.onUpdated as any).trigger(id, { status: 'complete' }, {}); };

  it('two pages finishing together: each overlay is shown once, not again on the next page of that tab', async () => {
    watchTabsForOverlay();
    await openItems([mk('a', { qty: 2 }), mk('b', { qty: 3 })]);
    await Promise.all([complete(1), complete(2)]);
    await tick();
    expect(shown()).toEqual([[1, 2], [2, 3]]);
    await complete(1); await complete(2); // the shopper moves on to another product
    await tick();
    expect(shown()).toHaveLength(2);
  });
  it('pressing Open twice keeps the overlays of both runs', async () => {
    watchTabsForOverlay();
    await Promise.all([openItems([mk('a')]), openItems([mk('b')])]);
    await complete(1); await complete(2);
    await tick();
    expect(shown().map(([id]) => id).sort()).toEqual([1, 2]);
  });
  it('one link Chrome refuses does not stop the others', async () => {
    watchTabsForOverlay();
    await openItems([mk('a'), mk('bad'), mk('c')]).catch(() => {});
    await complete(1); await complete(2);
    await tick();
    expect(shown().map(([id]) => id)).toEqual([1, 2]);
  });
  it('a page that failed to load gets its overlay after a reload', async () => {
    watchTabsForOverlay();
    await openItems([mk('a')]);
    inject.mockRejectedValueOnce(new Error('Frame with ID 0 is showing error page'));
    await complete(1);
    await tick();
    await complete(1);
    await tick();
    expect(inject).toHaveBeenCalledTimes(2);
  });
});
