import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyExtracted } from '../src/lib/extracted';
import { toItem } from '../src/lib/merge';
import type { Item, PricePoint } from '../src/lib/schema';
import { fit, price, priceLabel } from '../src/ui/label';
import { money, priceChange, priceMoves, priceSince } from '../src/ui/logic';
import { ratio, tokens } from './contrast';

// The rules in DESIGN.md that can be checked.
const at = (d: number) => `2026-01-0${d}T03:00:00.000Z`;
const mk = (points: (number | PricePoint)[], o: Partial<Item> = {}): Item => {
  const priceHistory = points.map((p, i) => (typeof p === 'number' ? { price: p, currency: 'THB', at: at(i + 1) } : p));
  return { ...toItem({ ...emptyExtracted(), name: 'Pipe', price: priceHistory.at(-1)?.price ?? null, currency: 'THB', url: 'https://a.test/1', productId: '1', qty: 1 }, { site: 's', capturedFrom: 'item', adapterVersion: null }), priceHistory, ...o };
};
const label = (it: Item) => priceLabel(it, () => {});

describe('contrast', () => {
  for (const mode of ['light', 'dark'] as const) it(`text keeps 4.5:1 and lines of controls 3:1 (${mode})`, () => {
    const t = tokens[mode], text: [string, string[]][] = [
      ['ink', ['shelf', 'row', 'label', 'steel']], ['mute', ['shelf', 'row', 'label', 'steel']], ['red', ['label', 'row', 'shelf', 'steel']],
      ['on-ink', ['ink']], ['on-low', ['low']], ['on-red', ['red']], ['on-bar', ['bar']], ['bar-mute', ['bar']]];
    for (const [fg, on] of text) for (const bg of on) expect(ratio(t[fg]!, t[bg]!), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    for (const bg of ['shelf', 'row', 'label']) for (const line of ['edge', 'focus']) expect(ratio(t[line]!, t[bg]!), `${line} on ${bg}`).toBeGreaterThanOrEqual(3);
  });
});

describe('the price label', () => {
  beforeEach(() => { vi.useFakeTimers({ now: new Date('2026-06-01T00:00:00Z') }); return () => vi.useRealTimers(); });

  it('is yellow only for a lower price on something still to buy', () => {
    const low = (it: Item) => !!label(it).querySelector('.low');
    expect(low(mk([390, 350]))).toBe(true);
    expect(low(mk([390, 350], { status: 'in-cart' }))).toBe(true);
    for (const status of ['bought', 'dropped'] as const) expect(low(mk([390, 350], { status }))).toBe(false);
    expect(low(mk([350, 390]))).toBe(false);
    expect(low(mk([350]))).toBe(false);
  });
  it('says how the price moved in words, and has an edge for each older price, two at most', () => {
    const seen = (it: Item) => [label(it).querySelector('.since')?.textContent, label(it).querySelectorAll('.old').length];
    expect(seen(mk([390, 350]))).toEqual(['฿40 less', 1]);
    expect(seen(mk([350, 390, 370, 380]))).toEqual(['฿30 more', 2]);
    expect(seen(mk([350, 350, 350]))).toEqual(['since 1 Jan', 0]);
    expect(label(mk([390, 350])).querySelector('button')!.getAttribute('aria-label')).toBe('฿350, ฿40 less than when saved. Price history of Pipe: 2 points, low ฿350, high ฿390');
  });
  it('without a price it says so, and has no history to open', () => {
    const el = label(mk([], { price: null }));
    expect(el.textContent).toBe('No price');
    expect(el.querySelector('button')).toBeNull();
  });
  it('reads as the same text as money(), for every kind of currency, and never as HTML', () => {
    for (const [v, c] of [[350, 'THB'], [88.5, 'THB'], [1234567.89, 'USD'], [12000, 'JPY'], [9, null], [5, '<i>X</i>'], [0, 'THB']] as const) {
      const el = price(v, c, 8);
      expect(el.textContent).toBe(money(v, c));
      expect(el.querySelector('i')).toBeNull();
    }
    expect(money(350, 'THB')).toBe('฿350');
    expect(money(88.5, 'THB')).toBe('฿88.50');
  });
  it('raises only the cents: two digits of a known currency. Else the point shows', () => {
    const raised = (v: number, c: string | null) => { const el = price(v, c, 10); return [el.querySelector('sup')?.textContent ?? null, !!el.querySelector('.vh')]; };
    expect(raised(12.5, 'THB')).toEqual(['50', true]);
    expect(raised(9.99, 'USD')).toEqual(['99', true]);
    for (const [v, c] of [[12.5, null], [12.55, null], [12.5, 'บาท'], [12.55, 'บาท'], [1250.5, 'JPY']] as const) {
      expect(raised(v, c), `${v} ${c}`).toEqual([null, false]);
      expect(price(v, c, 10).textContent).toBe(money(v, c));
    }
  });
  it('a price emptied in Notion is no lower price', () => {
    const gone = mk([350, 300], { price: null }), el = label(gone);
    expect(priceChange(gone)).toBeNull();
    expect(el.querySelector('.low')).toBeNull();
    expect(el.querySelector('.since')!.textContent).toBe('last ฿300');
    expect(el.querySelector('button')!.getAttribute('aria-label')).toMatch(/^No price, last ฿300\. Price history/);
  });
  it('a long price shrinks, down to a readable size', () => {
    expect(fit('3,749', 10)).toBe(1);
    expect(fit('12,345,678,901', 8)).toBeLessThan(0.7);
    expect(fit('9'.repeat(80), 8)).toBe(0.4);
  });
  it('knows since when a price holds, in its own currency', () => {
    expect(priceSince(mk([390, 350, 350]))).toBe(at(2));
    expect(priceSince(mk([350, { price: 9, currency: 'USD', at: at(2) }, 350]))).toBe(at(1));
    expect(priceMoves(mk([390, 350, 350, 390]))).toBe(2);
  });
});
