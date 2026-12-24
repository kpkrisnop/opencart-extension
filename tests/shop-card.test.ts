import 'fake-indexeddb/auto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { CARD_FONT } from '../src/ui/card-font';
import { fontProblem } from '../scripts/check-fonts';
import { dbOf } from '../src/lib/db';
import { MAIN } from '../src/lib/lists';
import { emptyExtracted } from '../src/lib/extracted';
import { toItem } from '../src/lib/merge';
import type { Item } from '../src/lib/schema';
import { mountApp } from '../src/ui/app';
import { money } from '../src/ui/logic';
import { cardData, showCard } from '../src/ui/shop-card';
import { tokens } from './contrast';

const db = dbOf(MAIN);

const mk = (o: Partial<Item> = {}): Item => ({
  ...toItem({ ...emptyExtracted(), name: 'Pipe', price: 88.5, currency: 'THB', url: 'https://a.test/1', productId: '1', qty: 2 }, { site: 's', capturedFrom: 'item', adapterVersion: null }),
  priceHistory: [{ price: 88.5, currency: 'THB', at: '2026-01-01T03:00:00.000Z' }], ...o });
const two = (a: number, b: number) => ({ price: b, priceHistory: [a, b].map((price) => ({ price, currency: 'THB', at: '2026-01-01T03:00:00.000Z' })) });

describe('the card on a shop page', () => {
  it('writes the price as the label does, and is yellow only by its rule', () => {
    expect(cardData(mk()).price.map((p) => p.text).join('')).toBe(money(88.5, 'THB'));
    expect(cardData(mk()).price.at(-1)).toEqual({ text: '50', as: 'sup' });
    expect(cardData(mk(two(390, 350)))).toMatchObject({ note: '฿40 less', tone: 'low' });
    expect(cardData(mk({ ...two(390, 350), status: 'bought' })).tone).toBeNull();
    expect(cardData(mk(two(350, 390)))).toMatchObject({ note: '฿40 more', tone: 'up' });
  });
  it('says what is missing: no variant, an unknown quantity, no price', () => {
    expect(cardData(mk({ variants: [], qty: 0, price: null, priceHistory: [] }))).toMatchObject({ variant: null, qty: null, price: [], note: null, tone: null });
    expect(cardData(mk({ variants: [{ name: 'Size', value: 'M' }] })).variant).toBe('Size: M');
  });
  it('has the colours of base.css, in light and dark', () => {
    const [light, dark] = String(showCard).split('prefers-color-scheme: dark') as [string, string];
    for (const [css, mode, least] of [[light, 'light', 12], [dark, 'dark', 9]] as const) {
      const found = [...css.matchAll(/--([\w-]+):\s*(#\w{6});/g)];
      expect(found.length).toBeGreaterThanOrEqual(least);
      for (const [, name, value] of found) expect(value, `${mode} ${name}`).toBe(tokens[mode][name!]);
    }
  });
  it('has the font of base.css, whole and for the same letters', () => {
    const css = readFileSync('src/ui/base.css', 'utf8');
    expect(CARD_FONT.map((f) => f.range)).toEqual([...css.matchAll(/unicode-range: ([^;]+);/g)].map((m) => m[1]));
    for (const { data } of CARD_FONT) expect(atob(data).slice(0, 4)).toBe('wOF2');
  });
});

describe('the link to the shop on a line', () => {
  let root: HTMLElement, sent: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    fakeBrowser.reset();
    sent = vi.fn(async () => undefined);
    vi.spyOn(fakeBrowser.runtime, 'sendMessage').mockImplementation(sent as any);
    await db.items.clear();
    await db.items.put(mk({ id: 'a' }));
    root = document.createElement('div');
    document.body.replaceChildren(root);
    mountApp(root, { compact: false, list: MAIN });
    await vi.waitFor(() => expect(root.querySelector('[data-testid=row-open]')).not.toBeNull());
    return () => vi.restoreAllMocks();
  });
  const click = (type: 'click' | 'auxclick', o: MouseEventInit) => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, ...o });
    sent.mockClear();
    root.querySelector('[data-testid=row-open]')!.dispatchEvent(e);
    return [e.defaultPrevented, sent.mock.calls.map(([m]) => (m as { how?: string }).how)];
  };

  it('is a real link, and each kind of click opens as Chrome would, with the card', () => {
    const a = root.querySelector<HTMLAnchorElement>('[data-testid=row-open]')!;
    expect([a.href, a.rel]).toEqual(['https://a.test/1', 'noreferrer']);
    expect(click('click', {})).toEqual([true, ['front']]);
    expect(click('click', { ctrlKey: true })).toEqual([true, ['behind']]);
    expect(click('click', { metaKey: true })).toEqual([true, ['behind']]);
    expect(click('click', { metaKey: true, shiftKey: true })).toEqual([true, ['front']]);
    expect(click('click', { shiftKey: true })).toEqual([true, ['window']]);
    expect(click('auxclick', { button: 1 })).toEqual([true, ['behind']]);
    // The menu with "Copy link address", and saving with Alt.
    expect(click('auxclick', { button: 2 })).toEqual([false, []]);
    expect(click('click', { altKey: true })).toEqual([false, []]);
  });
  it('opens without the card when the worker cannot be reached', async () => {
    const create = vi.spyOn(fakeBrowser.tabs, 'create').mockResolvedValue({} as any);
    sent.mockRejectedValueOnce(new Error('no receiver'));
    root.querySelector<HTMLElement>('[data-testid=row-open]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(create).toHaveBeenCalledWith({ url: 'https://a.test/1', active: true }));
  });
  it('tries once more when Chrome refused the tab, and says so when that fails too', async () => {
    const create = vi.spyOn(fakeBrowser.tabs, 'create').mockRejectedValue(new Error('no window'));
    sent.mockResolvedValueOnce({ error: 'Error: Chrome did not open the page.' });
    root.querySelector<HTMLElement>('[data-testid=row-open]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(root.querySelector('[data-testid=notice]')!.textContent).toBe('Could not open: Error: no window'));
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe('a build without its fonts', () => {
  const css = 'src: url("@f/files/thai.woff2") format("woff2"); src: url("@f/files/latin.woff2") format("woff2");';
  const out = (files: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), 'opencart-'));
    mkdirSync(join(dir, 'assets'));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, 'assets', name), text);
    try { return fontProblem(dir, css); } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  it('is refused, with the name of what is missing', () => {
    expect(out({ 'a.css': 'url(/assets/thai-1.woff2) url(/assets/latin-2.woff2)', 'thai-1.woff2': 'x', 'latin-2.woff2': 'x' })).toBeNull();
    expect(out({ 'a.css': css })).toMatch(/lacks the font thai\.woff2 and latin\.woff2\. Run "npm install"/); // what Vite leaves without the package
    expect(out({ 'a.css': 'url(/assets/thai-1.woff2)', 'thai-1.woff2': 'x', 'latin-2.woff2': 'x' })).toMatch(/lacks the font latin/); // there, but not used
    expect(out({ 'a.css': 'url(/assets/thai-1.woff2) url(/assets/latin-2.woff2)', 'thai-1.woff2': 'x', 'latin-2.woff2': '' })).toMatch(/latin/); // empty
    expect(fontProblem('/nowhere', css)).toMatch(/not usable and was deleted/);
    expect(fontProblem('/nowhere', '')).toMatch(/no font is named/); // the check itself must not go blind
  });
});
