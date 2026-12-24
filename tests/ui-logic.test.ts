import { describe, expect, it } from 'vitest';
import { emptyExtracted } from '../src/lib/extracted';
import { toItem } from '../src/lib/merge';
import { counts, emptyFilters, facets, filterItems, historyPoints, money, priceChange, totals, withTag, readSort, sortItems, writeSort, SORTS, type Sort } from '../src/ui/logic';

const mk = (o: any) => ({ ...toItem({ ...emptyExtracted(), name: o.name ?? 'x', price: o.price ?? 10, currency: 'THB', url: 'https://a/' + o.id, productId: o.id, qty: 1 }, { site: o.site ?? 's', capturedFrom: 'item', adapterVersion: null, tags: o.tags, project: o.project }), ...o.extra });

describe('ui logic', () => {
  const items = [mk({ id: '1', name: 'Red chair', tags: ['desk'], project: 'Office' }), mk({ id: '2', name: 'Pipe', tags: ['plumbing'], site: 't', extra: { status: 'bought' } }), mk({ id: '3', name: 'Lamp', tags: ['desk'], extra: { notes: 'warm white', aliases: ['โคมไฟ'] } })];
  it('filters by words (all must match, any field), tag, project, site, status', () => {
    const f = { q: '', status: 'all' as const, tag: '', project: '', site: '' };
    expect(filterItems(items, { ...f, q: 'warm' }).map((i) => i.productId)).toEqual(['3']);
    expect(filterItems(items, { ...f, q: 'โคมไฟ' })).toEqual([]); // an alias of an older version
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
  it('price change, totals, tags, money', () => {
    const it2 = { ...items[0]!, priceHistory: [{ price: 100, at: 'a' }, { price: 80, at: 'b' }], qty: 2, price: 80 };
    expect(priceChange(it2)).toEqual({ from: 100, to: 80, diff: -20 });
    expect(priceChange(items[0]!)).toBeNull();
    expect(totals([it2, items[2]!])).toEqual({ THB: 170 });
    expect(withTag(items[0]!, 'desk', true).tags).toEqual(['desk']);
    expect(withTag(items[0]!, 'desk', false).tags).toEqual([]);
    expect(money(1234.5, 'THB')).toMatch(/1,234\.5/);
    expect(money(null, 'THB')).toBe('–');
  });

  describe('order', () => {
    const at = (d: number) => `2026-01-0${d}T00:00:00.000Z`;
    const line = (id: string, o: any = {}) => mk({ id, name: id, extra: { createdAt: at(1), updatedAt: at(1), ...o } });
    const ids = (items: any[], sort: Sort) => sortItems(items, sort).map((i) => i.productId).join(' ');
    const both = (items: any[], by: Sort['by']) => [ids(items, { by, down: false }), ids(items, { by, down: true })];
    it('dates and names, both ways', () => {
      const three = [line('b', { createdAt: at(3), updatedAt: at(4) }), line('a', { createdAt: at(1), updatedAt: at(6) }), line('c', { createdAt: at(2), updatedAt: at(5) })];
      expect(both(three, 'updated')).toEqual(['b c a', 'a c b']);
      expect(both(three, 'created')).toEqual(['a c b', 'b c a']);
      expect(both(three, 'name')).toEqual(['a b c', 'c b a']);
      expect(filterItems(three, emptyFilters()).map((i) => i.productId).join(' ')).toBe('a c b'); // the usual order: last changed first
      expect(three.map((i) => i.productId).join(' ')).toBe('b a c'); // not touched
    });
    it('names as people read them: numbers by value, capitals beside small letters, Thai in its own order, after Latin', () => {
      const named = (...names: string[]) => names.map((name, i) => ({ ...line(String(i)), name }));
      expect(sortItems(named('M10 bolt', 'ท่อ', 'm2 bolt', 'กล่อง', 'Lamp', 'เก้าอี้'), { by: 'name', down: false }).map((i) => i.name)).toEqual(['Lamp', 'm2 bolt', 'M10 bolt', 'กล่อง', 'เก้าอี้', 'ท่อ']);
    });
    it('each currency is a group, baht first, and no price is last, both ways', () => {
      const p = (id: string, price: number | null, currency: string | null) => line(id, { price, currency });
      const all = [p('none', null, 'THB'), p('usd9', 9, 'USD'), p('b500', 500, 'THB'), p('odd3', 3, null), p('cny70', 70, 'CNY'), p('b20', 20, 'thb'), p('usd1', 1, 'USD')];
      expect(both(all, 'price')).toEqual(['b20 b500 cny70 usd1 usd9 odd3 none', 'b500 b20 cny70 usd9 usd1 odd3 none']);
      expect(ids([p('b1', 1, 'THB'), p('free', 0, 'THB')], { by: 'price', down: false })).toBe('free b1'); // 0 is a price
    });
    it('by person, nobody last both ways, and equal ones last changed first', () => {
      const w = (id: string, addedBy: string | undefined, d: number) => line(id, { addedBy, updatedAt: at(d) });
      const all = [w('x1', undefined, 9), w('som1', 'Som', 1), w('nid', 'Nid', 2), w('x2', ' ', 8), w('som3', 'som', 3)];
      expect(both(all, 'by')).toEqual(['nid som3 som1 x1 x2', 'som3 som1 nid x1 x2']);
    });
    it('is stored as text, and anything unknown gives the usual order', () => {
      for (const by of Object.keys(SORTS) as Sort['by'][]) for (const down of [true, false]) expect(readSort(writeSort({ by, down }))).toEqual({ by, down });
      for (const odd of [null, '', 'price', 'price sideways', 'toString up', 'constructor down', '{}']) expect(readSort(odd)).toEqual({ by: 'updated', down: true });
    });
  });
});
