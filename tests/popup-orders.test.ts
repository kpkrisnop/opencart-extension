import { describe, expect, it } from 'vitest';
import { againText, ordersNote, recordedText, rowKeys, short, stateText } from '../src/entrypoints/popup/orders';
import { emptyExtracted, type Extracted } from '../src/lib/extracted';
import type { Done, Purchase } from '../src/lib/purchases';

const row = (orderId: string | undefined, o: Partial<Extracted> = {}): Extracted => ({ ...emptyExtracted(), name: 'Lamp', price: 80, currency: 'THB', url: 'https://s.test/p/1', productId: '1', qty: 2, orderId, ...o });

describe('rows of a page of orders in the popup', () => {
  it('a row keeps its name when more orders load, and when its id is missing for once', () => {
    const a = row('A'), b = row('B'), red = row('A', { variants: [{ name: null, value: 'Red' }] });
    const [ka, kb, kr] = rowKeys([a, b, red]);
    expect(new Set([ka, kb, kr]).size).toBe(3);
    expect(rowKeys([row('C'), { ...a, productId: null, url: null }, red, b])).toEqual([expect.any(String), ka, kr, kb]);
    expect(new Set(rowKeys([a, a])).size).toBe(2);
  });
  it('products that are not certain are told, and never blamed on the shop', () => {
    const no = row('A', { productId: null }), one = 'OpenCart could not confirm which product this is. You can still record it and choose the line yourself.';
    expect(ordersNote([row('A')], [row('A')], 0)).toBe('');
    expect(ordersNote([no, row('B')], [no, row('B')], 0)).toBe(one);
    expect(ordersNote([no], [], 0)).toBe(''); // recorded already
    expect(ordersNote([no, no], [no, no], 0)).toContain('which products these are');
    expect(ordersNote([no, no, row('B')], [no, no, row('B')], 0)).toContain('which products 2 of these are');
    expect(ordersNote([], [], 0)).toContain('No orders were found');
    expect(ordersNote([], [], 2)).toBe('');
    expect(ordersNote([row('A', { price: null })], [row('A', { price: null })], 0)).toBe('Some rows have no name or price.');
  });
  it('after recording', () => {
    expect(recordedText({ recorded: 4, already: 0, toSort: 6 })).toBe('Recorded 4. 6 to sort.');
    expect(recordedText({ recorded: 3, already: 1, toSort: 6 }, 'Company')).toBe('Recorded 3 on Company. 1 was recorded already. 6 to sort.');
  });
  it('under a recorded row: what became of it', () => {
    const says = (state: Purchase['state'] | null, parts = 1, gone = 0, moved: string[] = [], list = 'main', names?: Record<string, string>) => stateText({ list, gone, moved, ...(state && { purchase: { state,
      ...(state === 'sorted' && { done: Array.from({ length: parts }, (_, i): Done => ({ how: 'new', line: 'x' + i, qty: 2 })) }) } }) } as any, 'main', names && ((id) => names[id]));
    const two = { main: 'Company', home: 'Private' };
    expect([says('to-sort'), says('ignored'), says('sorted'), says(null)]).toEqual(['Waiting in To sort.', 'Ignored.', 'Sorted: 2 as a line of its own.', 'On your list already, with this order number.']);
    const look = 'If someone moved it to another list, it still counts: look there before you click Sort again.', one = 'Its line was not found. ' + look;
    expect([says('sorted', 1, 1), says('sorted', 2, 2), says('sorted', 1, 1, [], 'main', two)]).toEqual([one, 'Its lines were not found. If someone moved them to another list, they still count: look there before you click Sort again.', one]);
    expect([says('sorted', 2, 1), says('sorted', 3, 1)]).toEqual([`1 of its 2 lines was not found. ${look} Sort again also undoes the other one.`, `1 of its 3 lines was not found. ${look} Sort again also undoes the others.`]);
    expect([says('to-sort', 1, 0, [], 'home', two), says('sorted', 1, 0, ['home'], 'main', two)]).toEqual(['On Private. Waiting in To sort.', 'Sorted: 2 as a line of its own. Now on Private.']);
    expect(says('sorted', 2, 1, ['home'], 'main', two)).toBe('1 of its 2 lines was not found. Look for the other one on Private.');
    expect([againText(0), againText(0, 'Private')]).toEqual(['It is to sort again.', 'It is to sort again on Private.']);
    expect(againText(1)).toContain('The line was changed since, so it stays as it is.');
  });
  it('a long name is cut for the button', () => {
    expect(short('Lamp')).toBe('Lamp');
    expect([...short('x'.repeat(40))]).toHaveLength(17);
  });
});
