import { describe, expect, it } from 'vitest';
import { emptyExtracted } from '../src/lib/extracted';
import { toItem } from '../src/lib/merge';
import { counts, facets, filterItems, historyPoints, money, priceChange, sparkPoints, totals, withTag } from '../src/ui/logic';

const mk = (o: any) => ({ ...toItem({ ...emptyExtracted(), name: o.name ?? 'x', price: o.price ?? 10, currency: 'THB', url: 'https://a/' + o.id, productId: o.id, qty: 1 }, { site: o.site ?? 's', capturedFrom: 'item', adapterVersion: null, tags: o.tags, project: o.project }), ...o.extra });

describe('ui logic', () => {
  const items = [mk({ id: '1', name: 'Red chair', tags: ['desk'], project: 'Office' }), mk({ id: '2', name: 'Pipe', tags: ['plumbing'], site: 't', extra: { status: 'bought' } }), mk({ id: '3', name: 'Lamp', tags: ['desk'], extra: { notes: 'warm white', aliases: ['โคมไฟ'] } })];
  it('filters by words (all must match, any field), tag, project, site, status', () => {
    const f = { q: '', status: 'all' as const, tag: '', project: '', site: '' };
    expect(filterItems(items, { ...f, q: 'warm' }).map((i) => i.productId)).toEqual(['3']);
    expect(filterItems(items, { ...f, q: 'โคมไฟ' }).map((i) => i.productId)).toEqual(['3']); // an alias
    expect(filterItems(items, { ...f, q: 'red office' }).map((i) => i.productId)).toEqual(['1']);
    expect(filterItems(items, { ...f, tag: 'desk' })).toHaveLength(2);
    expect(filterItems(items, { ...f, project: 'Office' })).toHaveLength(1);
    expect(filterItems(items, { ...f, site: 't' })).toHaveLength(1);
    expect(filterItems(items, { ...f, status: 'bought' })).toHaveLength(1);
  });
  it('counts and facets', () => {
    expect(counts(items)).toEqual({ all: 3, want: 2, 'in-cart': 0, bought: 1, dropped: 0 });
    expect(facets(items)).toEqual({ tags: ['desk', 'plumbing'], projects: ['Office'], sites: ['s', 't'] });
  });
  it('history points: newest first, the lowest marked, names kept', () => {
    const at = (d: number) => `2026-01-0${d}T00:00:00.000Z`;
    const it2 = { ...items[0]!, priceHistory: [{ price: 100, at: at(1) }, { price: 80, at: at(2), by: 'Som' }, { price: 5, currency: 'USD', at: at(3) }, { price: 90, at: at(4), by: 'Nid' }] };
    expect(historyPoints(it2)).toEqual([
      { price: 90, currency: 'THB', at: at(4), by: 'Nid', lowest: false },
      { price: 5, currency: 'USD', at: at(3), lowest: false }, // another currency cannot be compared
      { price: 80, currency: 'THB', at: at(2), by: 'Som', lowest: true },
      { price: 100, currency: 'THB', at: at(1), lowest: false }]);
    // Two people at the same time: the later one in the history first. Equal prices: none is lower.
    expect(historyPoints({ ...it2, priceHistory: [{ price: 80, at: at(1), by: 'Som' }, { price: 80, at: at(1), by: 'Nid' }] }).map((p) => [p.by, p.lowest])).toEqual([['Nid', false], ['Som', false]]);
    // No points, but a price: one point, with who saw it.
    expect(historyPoints({ ...it2, priceHistory: [], priceBy: 'Som' })).toMatchObject([{ price: 10, by: 'Som', at: it2.capturedAt, lowest: false }]);
    expect(historyPoints({ ...it2, priceHistory: [], price: null })).toEqual([]);
  });
  it('price change, totals, tags, money, sparkline', () => {
    const it2 = { ...items[0]!, priceHistory: [{ price: 100, at: 'a' }, { price: 80, at: 'b' }], qty: 2, price: 80 };
    expect(priceChange(it2)).toEqual({ from: 100, to: 80, diff: -20 });
    expect(priceChange(items[0]!)).toBeNull();
    expect(totals([it2, items[2]!])).toEqual({ THB: 170 });
    expect(withTag(items[0]!, 'desk', true).tags).toEqual(['desk']);
    expect(withTag(items[0]!, 'desk', false).tags).toEqual([]);
    expect(money(1234.5, 'THB')).toMatch(/1,234\.5/);
    expect(money(null, 'THB')).toBe('–');
    expect(sparkPoints([10, 20], 72, 22)).toBe('2,20 70,2');
    expect(sparkPoints([5, 5], 72, 22)).toBe('2,11 70,11');
  });
});
