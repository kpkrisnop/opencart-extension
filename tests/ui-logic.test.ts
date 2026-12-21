import { describe, expect, it } from 'vitest';
import { emptyExtracted } from '../src/lib/extracted';
import { toItem } from '../src/lib/merge';
import { counts, facets, filterItems, money, priceChange, sparkPoints, totals, withTag } from '../src/ui/logic';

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
