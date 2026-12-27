import { describe, expect, it } from 'vitest';
import { followCart, followVariants, sameProduct, type VariantRow } from '../src/entrypoints/popup/follow';
import type { ExtractResult } from '../src/lib/extract';
import { emptyExtracted, type Extracted } from '../src/lib/extracted';

const ex = (o: Partial<Extracted>): Extracted => ({ ...emptyExtracted(), ...o });
const res = (pageUrl: string, productId: string, name: string, o: Partial<ExtractResult> = {}): ExtractResult =>
  ({ mode: 'item', site: 's.test', pageUrl, source: 'generic', verified: true, missing: [[]], items: [ex({ productId, name })], ...o });

describe('is it still the same product', () => {
  const a = res('https://s.test/p/1', '1', 'Lamp');
  it.each([
    ['a variant in the address, with its own id', res('https://s.test/p/1?variant=9', '9', 'Lamp'), true],
    ['a name that follows the variant', res('https://s.test/p/1', '1', 'Lamp - Red'), true],
    ['another address for the same product', res('https://s.test/lamp-1', '1', 'Lamp'), true],
    ['another product under one path', res('https://s.test/p/1?id=2', '2', 'Glue'), false],
    ['another page where the shop left the old id', res('https://s.test/p/2', '1', 'Glue'), false],
    ['another product with the same name', res('https://s.test/p/2', '2', 'Lamp'), false],
    ['another shop', res('https://s.test/p/1', '1', 'Lamp', { site: 't.test' }), false],
    ['a cart', res('https://s.test/p/1', '1', 'Lamp', { mode: 'cart' }), false],
  ])('%s: %s', (_, b, same) => expect(sameProduct(a, b)).toBe(same));
});

describe('variants follow the page, except what was typed', () => {
  const page = (color: string, size: string) => [{ name: 'Color', value: color }, { name: 'Size', value: size }];
  const none = new Set<string>();
  const show = (rows: VariantRow[]) => rows.map((r) => `${r.name}=${r.value}`);
  it('updates untouched rows in place and keeps typed and added ones', () => {
    const rows = followVariants([], none, page('Red', 'S'));
    rows[0]!.value = 'Dark red';
    rows[0]!.typed = true;
    rows.push({ name: 'Length', value: '1 m', from: null, typed: true });
    const next = followVariants(rows, none, page('Blue', 'M'));
    expect(show(next)).toEqual(['Color=Dark red', 'Size=M', 'Length=1 m']);
    expect(next[1]).toBe(rows[1]);
    expect(show(followVariants(rows, none, []))).toEqual(['Color=Dark red', 'Length=1 m']);
  });
  it('a removed row stays away, and a group typed by hand is not doubled', () => {
    expect(show(followVariants([], new Set(['Color#0']), page('Blue', 'M')))).toEqual(['Size=M']);
    expect(show(followVariants([{ name: 'size', value: 'XL', from: null, typed: true }], none, page('Blue', 'M')))).toEqual(['Color=Blue', 'size=XL']);
  });
  it('entries without a name are told apart by their place', () => {
    const two = [{ name: null, value: 'a' }, { name: null, value: 'b' }];
    expect(show(followVariants(followVariants([], none, two), none, two))).toEqual(['=a', '=b']);
  });
});

describe('cart rows keep their tick and typed quantity', () => {
  const row = (productId: string, v = '') => ex({ productId, variants: v ? [{ name: null, value: v }] : [] });
  const yes = () => true;
  const A = { ticked: false, qty: '3' }, B = { ticked: true, qty: '' };
  it('when a row above goes away, or the order changes', () => {
    expect(followCart([row('1', 'S'), row('1', 'M')], [B, A], [row('1', 'M')], yes)).toEqual([A]);
    expect(followCart([row('1'), row('2')], [A, B], [row('2'), row('1')], yes)).toEqual([B, A]);
  });
  it('when the choice of a row changes, but not when two rows could be meant', () => {
    expect(followCart([row('1', 'S')], [A], [row('1', 'M')], yes)).toEqual([A]);
    expect(followCart([row('1', 'S'), row('1', 'M')], [A, B], [row('1', 'L')], yes)).toEqual([{ ticked: true, qty: '' }]);
  });
  it('orders: by order, name and choice, also when a read comes without ids; a new row says itself whether it is ticked', () => {
    const buy = (orderId: string, name: string, productId: string | null = null) => ex({ orderId, name, productId });
    expect(followCart([buy('1', 'Pump', '7'), buy('2', 'Pump', '7')], [A, B], [buy('2', 'Pump'), buy('1', 'Pump'), buy('3', 'Pump', '7')], (e) => e.orderId !== '3', true)).toEqual([B, A, { ticked: false, qty: '' }]);
  });
  it('a new row follows "select all"', () => expect(followCart([], [], [row('1')], () => false)).toEqual([{ ticked: false, qty: '' }]));
});
