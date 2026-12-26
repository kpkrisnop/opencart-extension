import { describe, expect, it } from 'vitest';
import type { Purchase, Suggestion } from '../src/lib/purchases';
import { REASONS } from '../src/lib/purchases';
import { STATUSES, type Item } from '../src/lib/schema';
import { doneText, leftText, lineText, newPrice, orderText, reasonText, resultText, undoneText, awayText, backText } from '../src/ui/sort-words';
import { full } from './sync-client';

const buy = (o: Partial<Purchase> = {}) => ({ site: 's.test', orderId: '77', price: 100, currency: 'THB', qty: 4, ...o }) as Purchase;

describe('what the To sort page says', () => {
  it('the result, for every status and quantity', () => {
    const says = (status: Item['status'], has: number, qty = 4) => resultText({ status, qty: has }, qty);
    expect(says('in-cart', 6)).toBe('4 Bought, 2 stay In cart');
    expect(says('want', 5)).toBe('4 Bought, 1 stays Want');
    expect(says('dropped', 4)).toBe('4 Bought, none left Dropped');
    expect(says('in-cart', 3)).toBe('4 Bought. Your list had 3 In cart.');
    expect(says('in-cart', 0.3, 0.1)).toBe('0.1 Bought, 0.2 stay In cart');
    expect(says('bought', 9)).toBe('Already Bought. Only the order number is added.');
    expect(resultText(null, 4)).toBe('4 Bought, as a line of its own');
  });
  it('a price only when confirming changes it', () => {
    const line = (o: Partial<Item> = {}) => full('1', { price: 80, currency: 'THB', ...o });
    expect(newPrice(line(), buy())).toEqual(['฿80', '฿100']);
    expect(newPrice(line({ price: null }), buy())).toEqual(['No price', '฿100']);
    for (const [l, p] of [[line({ price: 100 }), buy()], [line(), buy({ price: null })], [line({ status: 'bought' }), buy()], [null, buy()]] as const) expect(newPrice(l, p)).toBeNull();
  });
  it('every reason has a text', () => {
    for (const reason of REASONS) for (const status of STATUSES) expect(reasonText({ line: full('1', { status, variants: [{ name: null, value: 'Blue' }] }), reason } as Suggestion)).toBeTruthy();
  });
  it('a line in one sentence', () => {
    expect(lineText(full('1', { name: 'Lamp', variants: [{ name: null, value: 'Blue' }], price: 80, currency: 'THB', project: 'Yard', tags: ['gift'], qty: 2, status: 'in-cart' }))).toBe('Lamp, Blue, ฿80, Yard, gift, 2 In cart');
    expect(lineText(full('1', { name: 'Lamp', variants: [], price: null, project: null, tags: [], qty: 1, status: 'want' }))).toBe('Lamp, No price, 1 Want');
  });
  it('what is left of a split', () => {
    expect([leftText(1), leftText(2), leftText(-1), leftText(0)]).toEqual(['1 left. Where does it go?', '2 left. Where do they go?', '1 too many. Make a part smaller.', '']);
    expect(leftText(null)).toContain('How many'.toLowerCase());
  });
  it('what was done, and what Undo left', () => {
    const was = { status: 'in-cart', qty: 6, price: 1, currency: null, originalPrice: null } as const;
    expect(doneText([{ how: 'split', line: 'a', from: 'b', qty: 4, was }, { how: 'new', line: 'c', qty: 1 }])).toBe('4 taken from a line with 6 In cart. 1 as a line of its own');
    expect(doneText([{ how: 'became', line: 'a', qty: 6, was }, { how: 'added', line: 'c', qty: 1 }])).toBe('6 Bought. Before: 6 In cart. 1 noted on a line that was Bought already');
    expect(undoneText({ gone: 0, kept: 0 })).toBe('');
    expect(undoneText({ gone: 1, kept: 0 })).toContain('was not found');
    expect([awayText(1, ['Private']), awayText(2, ['Private', 'Home'])]).toEqual(['Its line is on Private now. Move it back to this list, then click Undo under Sorted.', 'Their lines are on Private and Home now. Move them back to this list, then click Undo under Sorted.']);
    expect([backText(1), backText(2)]).toEqual(['1 purchase left To sort: its Bought line is back.', '2 purchases left To sort: their Bought lines are back.']);
    expect(undoneText({ gone: 0, kept: 1 })).toContain('was changed since');
  });
  it('the order, with the words of the shop', () => {
    expect(orderText(buy({ orderStatus: 'Odd words' }))).toBe('Order 77 · Odd words');
  });
});
