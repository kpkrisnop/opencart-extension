import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { aboutTexts, answerText, savedText } from '../src/entrypoints/popup/answers';
import { OpenCartDB, saveItems } from '../src/lib/db';
import { emptyExtracted } from '../src/lib/extracted';
import { isOpen, toItem } from '../src/lib/merge';
import { projectKey } from '../src/lib/save-plan';
import { ItemSchema, type Item } from '../src/lib/schema';
import { answer, saveWith } from './answers';
import { NotionSim } from './notion-sim';
import { PROPERTIES } from '../src/sinks/rows';
import { computer, go } from './sync-client';

// Section 5 of docs/to-sort-brief.md: saving from a cart or a product page. Invented products only.
interface Own { project?: string | null; tags?: string[]; notes?: string; price?: number | null; productId?: string }
const made = (from: 'item' | 'cart', qty: number, { price = 100, productId = '1', ...own }: Own = {}) =>
  toItem({ ...emptyExtracted(), name: 'Lamp ' + productId, url: 'https://x.test/' + productId, productId, price, currency: 'THB', qty }, { site: 's', capturedFrom: from, adapterVersion: null, ...own });
/** "Save as In cart" on the product page. */
const put = (qty: number, own?: Own): Item => ({ ...page(qty, own), status: 'in-cart' });
const cart = (qty: number, own?: Own) => made('cart', qty, own), page = (qty: number, own?: Own) => made('item', qty, own);
/** A line on the list, saved some time ago. */
const on = (id: string, status: Item['status'], qty: number, own: Own = {}): Item => ({ ...made(status === 'want' ? 'item' : 'cart', qty, own), id, status, capturedAt: '2026-12-01T00:00:00.000Z', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' });
const store = async (...items: Item[]) => {
  const d = new OpenCartDB('save-' + Math.random());
  await d.items.bulkPut(items);
  return d;
};
/** The lines in short, open ones with their project and tags. */
const brief = async (d: OpenCartDB) => (await d.items.toArray()).map((l) => [l.status, l.qty, ...[l.project, ...l.tags].filter(Boolean)].join(' ')).sort();
const says = async (items: Item[], d: OpenCartDB) => (await saveItems(items, {}, d)).duplicates.map((q) => q.options.map((o) => answerText(o, q)));

describe('product page', () => {
  it('the only open line is In cart: a new Want line without a question', async () => {
    const old = on('c', 'in-cart', 4), d = await store(old);
    expect(await saveItems([page(2)], {}, d)).toMatchObject({ duplicates: [], saved: [{ merged: false }] });
    expect(await brief(d)).toEqual(['in-cart 4', 'want 2']);
    expect(await d.items.get('c')).toEqual(old);
  });
  it('an open Want line: add or replace, and the line In cart stays', async () => {
    const d = await store(on('w', 'want', 2), on('c', 'in-cart', 4));
    expect(await says([page(3)], d)).toEqual([['Add: 2 + 3 = 5', 'Replace: 2 becomes 3']]);
    await saveWith([page(3)], 'add', d);
    expect(await brief(d)).toEqual(['in-cart 4', 'want 5']);
  });
  it('another price is said before the click', async () => {
    const d = await store(on('w', 'want', 2));
    expect(await says([page(2, { price: 80 })], d)).toEqual([['Add: 2 + 2 = 4. Price ฿100 → ฿80', 'Replace: stays 2. Price ฿100 → ฿80']]);
  });
  it('names another project: a new line without a question', async () => {
    for (const own of [{ project: 'Home' }, { project: 'Home', tags: ['garden'] }]) {
      const old = on('w', 'want', 2, { project: 'Shed', tags: ['garden'] }), d = await store(old);
      expect(await saveItems([page(1, own)], {}, d)).toMatchObject({ duplicates: [], saved: [{ merged: false }] });
      expect(await d.items.get('w')).toEqual(old);
    }
  });
  it('names no project: it asks, with a new line among the answers', async () => {
    for (const own of [{}, { tags: ['GARDEN'] }]) {
      const d = await store(on('w', 'want', 2, { project: 'Shed', tags: ['garden', 'gift'] }));
      expect(await says([page(1, own)], d)).toEqual([['Add: 2 + 1 = 3', 'Replace: 2 becomes 1', 'New line: 1']]);
      await saveWith([page(1, own)], 'add', d);
      expect(await brief(d)).toEqual(['want 3 Shed garden gift']); // its own tags and project stay
    }
  });
  it('the same project is the same line, whatever the tags; new ones are added, and that is said', async () => {
    const d = await store(on('w', 'want', 2, { project: 'Shed', tags: ['garden', 'Gift'] }));
    expect(await says([page(1, { project: 'SHED', tags: ['gift', 'Garden'] })], d)).toEqual([['Add: 2 + 1 = 3', 'Replace: 2 becomes 1']]);
    expect(await says([page(1, { project: 'Shed', tags: ['urgent'], price: 80 })], d)).toEqual([['Add: 2 + 1 = 3, adds the tag urgent. Price ฿100 → ฿80', 'Replace: 2 becomes 1, adds the tag urgent. Price ฿100 → ฿80']]);
    await saveWith([page(1, { project: 'shed', tags: ['urgent', 'GIFT', 'red'] })], 'add', d);
    expect(await brief(d)).toEqual(['want 3 Shed garden Gift urgent red']);
    const none = await store(on('w', 'want', 2));
    expect(await says([page(1, { tags: ['a', 'b'] })], none)).toEqual([['Add: 2 + 1 = 3, adds the tags a, b', 'Replace: 2 becomes 1, adds the tags a, b']]);
  });
  it('lines that differ only in tags stay two; it asks which one', async () => {
    const d = await store(on('a', 'want', 2, { project: 'Shed', tags: ['garden'] }), on('b', 'want', 3, { project: 'Shed', tags: ['desk'] }), on('c', 'want', 9, { project: 'Home' }));
    expect((await says([page(1, { project: 'Shed' })], d))[0]!.sort()).toEqual(['Add to Shed, desk: 3 + 1 = 4', 'Add to Shed, garden: 2 + 1 = 3', 'Replace Shed, desk: 3 becomes 1', 'Replace Shed, garden: 2 becomes 1']);
    await saveWith([page(1, { project: 'Shed' })], 'add', d, 'b');
    expect(await brief(d)).toEqual(['want 2 Shed garden', 'want 4 Shed desk', 'want 9 Home']);
    expect((await says([page(1)], d))[0]).toHaveLength(7); // no project named: all three, and a new line
  });
});

describe('cart', () => {
  it('6 in Want and 4 in the cart: 4 In cart, 2 stay in Want', async () => {
    const old = on('w', 'want', 6, { project: 'Shed', tags: ['garden'], notes: 'by the door' }), d = await store(old);
    expect(await says([cart(4)], d)).toEqual([['Update: 4 In cart, 2 stay in Want', 'New line: 4 In cart']]);
    expect(await d.items.toArray()).toEqual([old]); // nothing without an answer
    await saveWith([cart(4)], 'update', d);
    expect(await d.items.get('w')).toMatchObject({ status: 'want', qty: 2, project: 'Shed', tags: ['garden'], notes: 'by the door' });
    expect((await d.items.toArray()).find((l) => l.id !== 'w')).toMatchObject({ status: 'in-cart', qty: 4, project: 'Shed', tags: ['garden'], notes: 'by the door' });
  });
  it('2 in Want and 4 in the cart: the same line, and nothing left in Want', async () => {
    const d = await store(on('w', 'want', 2, { project: 'Shed' }));
    expect(await says([cart(4)], d)).toEqual([['Update: 4 In cart, nothing left in Want', 'New line: 4 In cart']]);
    await saveWith([cart(4)], 'update', d);
    expect(await d.items.toArray()).toMatchObject([{ id: 'w', status: 'in-cart', qty: 4, project: 'Shed' }]);
  });
  it('the same cart twice and three times changes nothing', async () => {
    const d = await store(on('w', 'want', 6));
    await saveWith([cart(4)], 'update', d);
    const before = await d.items.toArray();
    for (let i = 0; i < 2; i++) expect(await saveItems([cart(4)], {}, d)).toMatchObject({ saved: [], duplicates: [], same: [{ unused: false }], ids: [] });
    expect(await d.items.toArray()).toEqual(before);
  });
  it('more in the cart: only what is more comes from Want', async () => {
    const d = await store(on('c', 'in-cart', 4), on('w', 'want', 2));
    expect(await says([cart(5)], d)).toEqual([['Update: 5 In cart, 1 stays in Want']]);
    await saveWith([cart(5)], 'update', d);
    expect(await brief(d)).toEqual(['in-cart 5', 'want 1']);
    // Used up, and there is a line In cart with the same project and tags already: one line is left.
    expect(await says([cart(7)], d)).toEqual([['Update: 7 In cart, nothing left in Want']]);
    await saveWith([cart(7)], 'update', d);
    expect(await d.items.toArray()).toMatchObject([{ id: 'c', status: 'in-cart', qty: 7 }]);
    expect(await says([cart(8)], d)).toEqual([['Update: 7 In cart becomes 8']]);
  });
  it('a Want line that goes leaves its notes, its orders and its first date, and is deleted in Notion', async () => {
    const d = await store(on('c', 'in-cart', 1, { notes: 'a' }), { ...on('w', 'want', 1, { notes: 'b' }), createdAt: '2026-11-01T00:00:00.000Z', orders: [{ id: 'A', qty: 1 }] });
    await answer((a) => saveItems([cart(2)], a, d, 'ds'), 'update');
    expect(await d.items.toArray()).toMatchObject([{ id: 'c', qty: 2, notes: 'a\nb', createdAt: '2026-11-01T00:00:00.000Z', orders: [{ id: 'A', qty: 1 }] }]);
    expect(await d.deleted.toArray()).toMatchObject([{ ds: 'ds', id: 'w', used: { id: 'w', status: 'want', qty: 1 } }]);
    expect((await d.deleted.toArray())[0]!.used).not.toHaveProperty('orders'); // they are on the other line, and count once
  });
  it('fewer in the cart: the lower number, and nothing goes back to Want', async () => {
    const d = await store(on('c', 'in-cart', 4), on('w', 'want', 2));
    expect(await says([cart(3)], d)).toEqual([['Update: 3 In cart instead of 4. Nothing goes back to Want']]);
    await saveWith([cart(3)], 'update', d);
    expect(await brief(d)).toEqual(['in-cart 3', 'want 2']);
  });
  it('a new line, although there is one in Want: that one stays', async () => {
    const old = on('w', 'want', 6, { project: 'Shed' }), d = await store(old);
    await saveWith([cart(4)], 'separate', d);
    expect(await brief(d)).toEqual(['in-cart 4', 'want 6 Shed']);
    expect(await d.items.get('w')).toEqual(old);
    expect((await saveItems([cart(4)], {}, d)).same).toHaveLength(1);
  });
  it('two rows of the same choice count together, also when it is saved again', async () => {
    const d = await store();
    await saveItems([cart(1), cart(3)], {}, d);
    expect(await brief(d)).toEqual(['in-cart 4']);
    expect((await saveItems([cart(1), cart(3)], {}, d)).same).toHaveLength(1);
    expect(await says([cart(1), cart(5)], d)).toEqual([['Update: 4 In cart becomes 6']]);
  });
  it('quantities with a fraction', async () => {
    const d = await store(on('w', 'want', 0.3));
    expect(await says([cart(0.1), cart(0.1)], d)).toEqual([['Update: 0.2 In cart, 0.1 stay in Want', 'New line: 0.2 In cart']]);
  });
  it('names a project that the Want line does not have: a new line, and Want stays', async () => {
    const d = await store(on('w', 'want', 6, { project: 'Shed' }));
    expect((await saveItems([cart(4, { project: 'Home' })], {}, d)).duplicates).toEqual([]);
    expect(await brief(d)).toEqual(['in-cart 4 Home', 'want 6 Shed']);
  });
  it('pieces from Want join the line In cart of the same project, with the tags of both', async () => {
    const d = await store(on('c', 'in-cart', 1, { project: 'Shed', tags: ['desk'] }), on('w', 'want', 5, { project: 'shed', tags: ['garden'] }));
    expect(await says([cart(3, { tags: ['urgent'] })], d)).toEqual([['Update: 3 In cart, 3 stay in Want, adds the tags urgent, garden', 'New line: 2 more In cart']]);
    await saveWith([cart(3, { tags: ['urgent'] })], 'update', d);
    expect(await brief(d)).toEqual(['in-cart 3 Shed desk urgent garden', 'want 3 shed garden']);
  });
  it('as many as before, but another price, a new tag or a note: it asks before it changes the line', async () => {
    const d = await store(on('c', 'in-cart', 4));
    expect(await says([cart(4, { price: 80 })], d)).toEqual([['Update: 4 stay In cart. Price ฿100 → ฿80']]);
    expect(await says([cart(4, { notes: 'blue box' })], d)).toEqual([['Update: 4 stay In cart. Your note is added']]);
    expect(await says([cart(4, { tags: ['urgent'] })], d)).toEqual([['Update: 4 stay In cart, adds the tag urgent']]);
    await saveWith([cart(4, { price: 80, notes: 'blue box' })], 'update', d);
    expect(await d.items.toArray()).toMatchObject([{ id: 'c', qty: 4, price: 80, notes: 'blue box' }]);
  });
  it('Bought and Dropped lines are never touched', async () => {
    const old = [on('b', 'bought', 2), on('x', 'dropped', 3)], d = await store(...old);
    expect((await saveItems([cart(4), page(1, { productId: '2' })], {}, d)).duplicates).toEqual([]);
    expect(await d.items.bulkGet(['b', 'x'])).toEqual(old);
    await saveWith([cart(6)], 'update', d);
    expect(await d.items.bulkGet(['b', 'x'])).toEqual(old);
    expect(await brief(d)).toEqual(['bought 2', 'dropped 3', 'in-cart 6', 'want 1']);
  });
});

describe('"Save as In cart" on a product page: so many were just put in the cart', () => {
  it('no open line: a new one, without a question, also beside Bought and Dropped', async () => {
    const old = [on('b', 'bought', 2), on('x', 'dropped', 3)], d = await store(...old);
    expect(await saveItems([put(4)], {}, d)).toMatchObject({ duplicates: [], saved: [{ merged: false, item: { capturedFrom: 'item' } }] });
    expect(await brief(d)).toEqual(['bought 2', 'dropped 3', 'in-cart 4']);
    await saveWith([put(1)], 'add', d);
    expect(await d.items.bulkGet(['b', 'x'])).toEqual(old);
  });
  it('a line in Want: the pieces come from there', async () => {
    const d = await store(on('w', 'want', 6, { project: 'Shed', tags: ['garden'], notes: 'by the door' }));
    expect(await says([put(4, { project: 'Shed' })], d)).toEqual([['Update: 4 In cart, 2 stay in Want', 'New line: 4 In cart']]);
    expect(await says([put(4, { tags: ['urgent'] })], d)).toEqual([['Update: 4 In cart, 2 stay in Want, adds the tag urgent', 'New line: 4 In cart']]);
    await saveWith([put(4)], 'update', d);
    expect(await brief(d)).toEqual(['in-cart 4 Shed garden', 'want 2 Shed garden']);
    const e = await store(on('w', 'want', 2));
    await saveWith([put(4)], 'update', e);
    expect(await e.items.toArray()).toMatchObject([{ id: 'w', status: 'in-cart', qty: 4 }]);
    await saveWith([put(1, { productId: '1' })], 'replace', e);
    expect(await brief(e)).toEqual(['in-cart 1']);
  });
  it('a new line, although there is one in Want: that one stays', async () => {
    const d = await store(on('w', 'want', 6));
    await saveWith([put(4)], 'separate', d);
    expect(await brief(d)).toEqual(['in-cart 4', 'want 6']);
  });
  it('a line In cart: add or replace', async () => {
    const d = await store(on('c', 'in-cart', 4));
    expect(await says([put(2)], d)).toEqual([['Add: 4 + 2 = 6 In cart', 'Replace: 4 becomes 2']]);
    await saveWith([put(2)], 'add', d);
    expect(await brief(d)).toEqual(['in-cart 6']);
    const e = await store(on('c', 'in-cart', 4, { project: 'Shed' }));
    expect(await says([put(2)], e)).toEqual([['Add: 4 + 2 = 6 In cart', 'Replace: 4 becomes 2', 'New line: 2 In cart']]);
    expect((await saveItems([put(2, { project: 'Home' })], {}, e)).duplicates).toEqual([]); // another project: no question
    expect(await brief(e)).toEqual(['in-cart 2 Home', 'in-cart 4 Shed']);
  });
  it('both: what is added comes from Want, and a lower number gives nothing back', async () => {
    const both = () => store(on('c', 'in-cart', 4), on('w', 'want', 3, { tags: ['a'] }));
    let d = await both();
    expect(await says([put(2)], d)).toEqual([['Add: 4 + 2 = 6 In cart, 1 stays in Want, adds the tag a', 'Replace: 4 becomes 2']]);
    expect(await says([put(6)], d)).toEqual([['Add: 4 + 6 = 10 In cart, nothing left in Want, adds the tag a', 'Replace: 4 becomes 6, 1 stays in Want, adds the tag a']]);
    await saveWith([put(2)], 'add', d);
    expect(await brief(d)).toEqual(['in-cart 6 a', 'want 1 a']);
    d = await both();
    await saveWith([put(6)], 'add', d);
    expect(await brief(d)).toEqual(['in-cart 10 a']);
    d = await both();
    await saveWith([put(6)], 'replace', d);
    expect(await brief(d)).toEqual(['in-cart 6 a', 'want 1 a']);
    d = await both();
    await saveWith([put(2)], 'replace', d);
    expect(await brief(d)).toEqual(['in-cart 2', 'want 3 a']);
  });
  it('several lines fit: which one, each with status, quantity, project and tags', async () => {
    const d = await store(on('c', 'in-cart', 4, { project: 'Home', tags: ['desk'] }), on('e', 'in-cart', 1, { project: 'Home', tags: ['gift'] }), on('w', 'want', 3, { project: 'Shed', tags: ['garden'] }));
    const [q] = (await saveItems([put(2)], {}, d)).duplicates;
    expect(aboutTexts(q!).sort()).toEqual(['On the list: 1 · Home · gift · In cart', 'On the list: 3 · Shed · garden · Want', 'On the list: 4 · Home · desk · In cart', 'This page: 2.']);
    expect(q!.options.map((o) => answerText(o, q!)).sort()).toEqual(['Add to Home, desk: 4 + 2 = 6 In cart', 'Add to Home, gift: 1 + 2 = 3 In cart', 'New line: 2 In cart', 'Replace Home, desk: 4 becomes 2', 'Replace Home, gift: 1 becomes 2',
      'Update Shed, garden: 2 In cart, 1 stays in Want']);
    await saveWith([put(2)], 'add', d, 'e');
    expect(await brief(d)).toEqual(['in-cart 3 Home gift', 'in-cart 4 Home desk', 'want 3 Shed garden']);
  });
  it('the cart page has the last word: 4, the same 4, then 6', async () => {
    const d = await store(on('w', 'want', 5));
    await saveWith([put(4)], 'update', d);
    const before = await d.items.toArray();
    expect(await saveItems([cart(4)], {}, d)).toMatchObject({ saved: [], duplicates: [], same: [{ unused: false }] });
    expect(await d.items.toArray()).toEqual(before);
    expect(await says([cart(6)], d)).toEqual([['Update: 6 In cart, nothing left in Want']]);
    await saveWith([cart(6)], 'update', d);
    expect(await brief(d)).toEqual(['in-cart 6']);
  });
  it('an answer to one button is none to the other', async () => {
    const d = await store(on('w', 'want', 5), on('c', 'in-cart', 1)), [q] = (await saveItems([page(2)], {}, d)).duplicates;
    expect((await saveItems([put(2)], { [q!.key]: { option: q!.options[0]!.id, seen: q!.seen } }, d)).duplicates).toMatchObject([{ again: true }]);
  });
});

describe('several lines', () => {
  const two = () => store(on('a', 'in-cart', 2, { project: 'Home' }), on('b', 'in-cart', 3, { project: 'Shed', tags: ['garden'] }));
  it('In cart: their sum counts, and equal changes nothing', async () => {
    const d = await two(), before = await d.items.toArray();
    expect(await saveItems([cart(5)], {}, d)).toMatchObject({ saved: [], duplicates: [], same: [{ unused: false }] });
    for (const own of [{ project: 'Attic' }, { tags: ['desk'] }]) expect(await saveItems([cart(5, own)], {}, d)).toMatchObject({ saved: [], duplicates: [], same: [{ unused: true }] });
    expect(await d.items.toArray()).toEqual(before);
  });
  it('In cart: another number asks which line', async () => {
    const d = await two();
    expect((await says([cart(6)], d))[0]!.sort()).toEqual(['New line: 1 more In cart', 'Update Home: 2 In cart becomes 3', 'Update Shed, garden: 3 In cart becomes 4']);
    await saveWith([cart(6)], 'update', d, 'b');
    expect(await brief(d)).toEqual(['in-cart 2 Home', 'in-cart 4 Shed garden']);
    expect((await says([cart(5)], d))[0]!.sort()).toEqual(['Update Home: 1 In cart instead of 2. Nothing goes back to Want', 'Update Shed, garden: 3 In cart instead of 4. Nothing goes back to Want']);
  });
  it('In cart: the save names another project: the answer says that the line keeps its own', async () => {
    const d = await store(on('a', 'in-cart', 2, { project: 'Home' })), e = await store(on('a', 'in-cart', 2));
    expect((await says([cart(6, { project: 'Shed' })], d))[0]).toEqual(['Update: 2 In cart becomes 6. The project stays Home', 'New line: 4 more In cart']);
    expect((await says([cart(1, { project: 'Shed' })], d))[0]).toEqual(['Update: 1 In cart instead of 2. The project stays Home. Nothing goes back to Want']);
    expect((await says([cart(6, { project: 'Shed' })], e))[0]![0]).toBe('Update: 2 In cart becomes 6. It stays without a project');
    expect((await says([cart(6, { project: 'home' })], d))[0]).toEqual(['Update: 2 In cart becomes 6']);
  });
  it('In cart: a line that the lower number leaves nothing for is Dropped, and that is said', async () => {
    const d = await two();
    expect((await says([cart(1)], d))[0]!.sort()).toEqual(['Update Home: 2 In cart becomes Dropped. Shed, garden: 1 In cart instead of 3. Nothing goes back to Want',
      'Update Shed, garden: 3 In cart becomes Dropped. Home: 1 In cart instead of 2. Nothing goes back to Want']);
    await saveWith([cart(1)], 'update', d, 'a');
    expect(await brief(d)).toEqual(['dropped 2 Home', 'in-cart 1 Shed garden']);
  });
  it('of Want in two projects: each is an answer, and only that one changes', async () => {
    const d = await store(on('a', 'want', 2, { project: 'Home' }), on('b', 'want', 6, { project: 'Shed' }));
    expect((await says([cart(4)], d))[0]!.sort()).toEqual(['New line: 4 In cart', 'Update Home: 4 In cart, nothing left of this line in Want', 'Update Shed: 4 In cart, 2 of this line stay in Want']);
    await saveWith([cart(4)], 'update', d, 'b');
    expect(await brief(d)).toEqual(['in-cart 4 Shed', 'want 2 Home', 'want 2 Shed']);
  });
  it('that look the same: they are told apart and stay two', async () => {
    const d = await store(on('a', 'want', 2), on('b', 'want', 6));
    expect((await says([cart(4)], d))[0]!.sort()).toEqual(['New line: 4 In cart', 'Update no project (2 Want): 4 In cart, nothing left of this line in Want', 'Update no project (6 Want): 4 In cart, 2 of this line stay in Want']);
    await saveWith([cart(4)], 'update', d, 'b');
    expect(await brief(d)).toEqual(['in-cart 4', 'want 2', 'want 2']);
  });
  it('of one project with other tags: which one In cart, and which one it is taken from', async () => {
    const d = await store(on('c', 'in-cart', 1, { project: 'Shed', tags: ['x'] }), on('v', 'want', 1, { project: 'Shed', tags: ['a'] }), on('w', 'want', 6, { project: 'Shed', tags: ['b'] }));
    expect((await says([cart(3)], d))[0]!.sort()).toEqual(['New line: 2 more In cart', 'Update: 3 In cart, 4 of Shed, b stay in Want, adds the tag b', 'Update: 3 In cart, nothing left of Shed, a in Want, adds the tag a']);
    const e = await store(on('c', 'in-cart', 1, { tags: ['x'] }), on('e', 'in-cart', 1, { tags: ['y'] }), on('w', 'want', 6, { tags: ['b'] }));
    expect((await says([cart(3)], e))[0]!.sort()).toEqual(['Update no project, x: 2 In cart, 5 stay in Want, adds the tag b', 'Update no project, y: 2 In cart, 5 stay in Want, adds the tag b']);
  });
  it('one save with several projects makes one line for each project', async () => {
    const d = await store(), rows = () => [cart(1, { project: 'Home', tags: ['a', 'B'] }), cart(2, { project: 'home', tags: ['c', 'A'] }), cart(4, { project: 'Shed' }), cart(1)];
    await saveItems(rows(), {}, d);
    expect(await brief(d)).toEqual(['in-cart 1', 'in-cart 3 Home a B c', 'in-cart 4 Shed']);
    expect((await saveItems(rows(), {}, d)).same).toHaveLength(3); // each compared with its own project
  });
  it('without any id two rows can be two products: they are never joined', async () => {
    const d = await store(), row = () => ({ ...cart(1), productId: 'unknown', productKey: 's:unknown' });
    await saveItems([row(), row()], {}, d);
    expect((await saveItems([row()], {}, d)).duplicates).toEqual([]);
    expect(await d.items.count()).toBe(3);
  });
});

describe('what is written is what was shown', () => {
  const changes: [string, (d: OpenCartDB) => Promise<unknown>][] = [
    ['the quantity', (d) => d.items.update('w', { qty: 5 })],
    ['the status', (d) => d.items.update('w', { status: 'in-cart' })],
    ['the project', (d) => d.items.update('w', { project: 'Home' })],
    ['a tag', (d) => d.items.update('w', { tags: ['new'] })],
    ['the price', (d) => d.items.update('w', { price: 90 })],
    ['another line', (d) => d.items.put(on('n', 'in-cart', 1))],
  ];
  it.each(changes)('%s changed before the answer: nothing is written, and it asks again', async (_, change) => {
    const d = await store(on('w', 'want', 6)), save = (a = {}) => saveItems([cart(4), cart(1, { productId: '2' })], a, d);
    const [q] = (await save()).duplicates, answers = { [q!.key]: { option: q!.options[0]!.id, seen: q!.seen } };
    await change(d);
    const before = await d.items.toArray(), again = await save(answers);
    expect(again).toMatchObject({ saved: [], ids: [], duplicates: [{ again: true }] });
    expect(await d.items.toArray()).toEqual(before);
    const [now] = again.duplicates;
    expect((await save({ [now!.key]: { option: now!.options[0]!.id, seen: now!.seen } })).duplicates).toEqual([]);
  });
  it('the line was bought meanwhile: it is not touched, and the product is new', async () => {
    const d = await store(on('w', 'want', 6)), [q] = (await saveItems([cart(4)], {}, d)).duplicates;
    await d.items.update('w', { status: 'bought' });
    await saveItems([cart(4)], { [q!.key]: { option: q!.options[0]!.id, seen: q!.seen } }, d);
    expect(await brief(d)).toEqual(['bought 6', 'in-cart 4']);
  });
  it('the page has another number by then: it asks again', async () => {
    const d = await store(on('w', 'want', 6)), [q] = (await saveItems([cart(4)], {}, d)).duplicates;
    expect((await saveItems([cart(5)], { [q!.key]: { option: q!.options[0]!.id, seen: q!.seen } }, d)).duplicates).toHaveLength(1);
  });
  it('only a note or a picture changed: the answer counts, and the note stays', async () => {
    const d = await store(on('w', 'want', 2)), [q] = (await saveItems([cart(4)], {}, d)).duplicates;
    await d.items.update('w', { notes: 'typed meanwhile' });
    await saveItems([cart(4)], { [q!.key]: { option: q!.options[0]!.id, seen: q!.seen } }, d);
    expect(await d.items.get('w')).toMatchObject({ status: 'in-cart', qty: 4, notes: 'typed meanwhile' });
  });
  it('one of several products without an answer: nothing of the save is written', async () => {
    const d = await store(on('w', 'want', 6), on('v', 'want', 1, { productId: '2' })), before = await d.items.toArray();
    const rows = () => [cart(4), cart(3, { productId: '2' }), cart(1, { productId: '3' })], [q] = (await saveItems(rows(), {}, d)).duplicates;
    const res = await saveItems(rows(), { [q!.key]: { option: q!.options[0]!.id, seen: q!.seen } }, d);
    expect(res).toMatchObject({ saved: [], duplicates: [{ productKey: 's:2', again: false }] });
    expect(await d.items.toArray()).toEqual(before);
  });
});

it('random lists and carts: the cart is what is In cart, and nothing changes that was not in the answer', async () => {
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const own = (): Own => ({ project: [null, 'Home', 'shed', 'Shed'][rnd(4)]!, tags: [[], [], ['a'], ['A', 'b'], ['b', 'a']][rnd(5)]! });
  const sum = (lines: Item[], status: Item['status']) => lines.filter((l) => l.status === status).reduce((n, l) => n + l.qty, 0);
  for (let round = 0; round < 150; round++) {
    const start = Array.from({ length: rnd(6) }, (_, i) => on('l' + i, (['want', 'want', 'in-cart', 'bought', 'dropped'] as const)[rnd(5)]!, 1 + rnd(6), own()));
    const d = await store(...start);
    for (let step = 0; step < 6; step++) {
      const before = await d.items.toArray(), n = 1 + rnd(9), named = rnd(3) ? {} : own();
      const rows = () => (n > 1 && n % 2 ? [cart(1, named), cart(n - 1, named)] : [cart(n, named)]);
      const { duplicates: [q] } = await saveItems(rows(), {}, d), o = q?.options[rnd(q.options.length)];
      if (q) {
        expect(await d.items.toArray()).toEqual(before);
        await saveItems(rows(), { [q.key]: { option: o!.id, seen: q.seen } }, d);
      }
      const after = await d.items.toArray(), shown = q ? answerText(o!, q) : '';
      expect(sum(after, 'in-cart')).toBe(n);
      after.forEach((l) => ItemSchema.parse(l));
      // Tags are only added, and every new one is named.
      for (const { was, now } of o?.changes ?? []) if (was && now) {
        const more = now.tags.filter((t) => !was.tags.includes(t));
        expect([was.tags.every((t) => now.tags.includes(t)), more.every((t) => shown.includes(t))]).toEqual([true, true]);
      }
      // Lines that the answer does not name are as they were, Bought and Dropped ones always.
      const touched = new Set(o?.changes.flatMap((c) => (c.was ? [c.was.id] : [])));
      for (const l of before) if (!touched.has(l.id)) expect(after.find((x) => x.id === l.id)).toEqual(l);
      expect(o?.changes.every((c) => !c.was || isOpen(c.was)) ?? true).toBe(true);
      // Pieces leave Want only when the words say how many are left.
      const lost = sum(before, 'want') - sum(after, 'want');
      expect(lost >= 0 && lost <= Math.max(0, n - sum(before, 'in-cart'))).toBe(true);
      if (lost) expect(shown).toMatch(/In cart, (\d+ (of .+ )?stays?|nothing left( of .+)?) in Want/);
      // No second line In cart in the same project, unless there were two before.
      const twice = (lines: Item[]) => { const all = lines.filter((l) => l.status === 'in-cart').map(projectKey); return all.length - new Set(all).size; };
      expect(twice(after)).toBeLessThanOrEqual(twice(before));
      // The same cart again asks nothing, unless the line of the answer got none of the new tags because it was Dropped.
      if (o?.changes[0]!.now!.status !== 'dropped') expect(await saveItems(rows(), {}, d)).toMatchObject({ saved: [], duplicates: [] });
      expect(await d.items.toArray()).toEqual(after);
      if (!rnd(3)) await saveItems([page(1 + rnd(4), { project: 'New ' + round + step })], {}, d);
    }
  }
}, 60_000);

describe('with Notion', () => {
  let notion: NotionSim, ds: string;
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 22, 3, 0, 10), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    notion = new NotionSim();
    ds = notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id;
    vi.stubGlobal('fetch', notion.fetch);
    return () => { vi.useRealTimers(); vi.unstubAllGlobals(); };
  });
  const there = () => notion.rows(ds).map((r) => { const x = notion.show(r).properties; return x.Status.select.name + ' ' + x.Qty.number; }).sort();
  const later = () => vi.setSystemTime(Date.now() + 5 * 60_000);
  it('"bought" on another computer wins over a cart save that did not know of it', async () => {
    const a = await computer(), b = await computer();
    for (const c of [a, b]) await c.connect(ds);
    await go((await a.save(on('w', 'want', 2)))());
    await go(b.open());
    later();
    await go((await b.edit('w', { status: 'bought' }))());
    const res = await answer((x) => a.m.saveItems([cart(4)], x), 'update');
    expect(await a.item('w')).toMatchObject({ status: 'in-cart' });
    later();
    await go(a.m.requestSync({ ids: res.ids }));
    expect(await a.item('w')).toMatchObject({ status: 'bought' });
    expect(there()).toHaveLength(1);
    expect(there()[0]).toMatch(/^bought/);
  });
  it('a part from Want, and then the rest of it, arrive; the line that goes is in the trash', async () => {
    const a = await computer(), b = await computer();
    for (const c of [a, b]) await c.connect(ds);
    await go((await a.save(on('w', 'want', 6)))());
    for (const [n, left] of [[4, ['in-cart 4', 'want 2']], [6, ['in-cart 6']]] as const) {
      later();
      const { ids } = await answer((x) => a.m.saveItems([cart(n)], x, ds), 'update');
      await go(a.m.requestSync({ ids }));
      later();
      await go(b.open());
      expect([there(), (await b.items()).map((l) => l.status + ' ' + l.qty).sort()]).toEqual([left, left]);
    }
  });
});

describe('words', () => {
  it('what is on the list and on the page', async () => {
    const texts = async (d: OpenCartDB, it: Item) => aboutTexts((await saveItems([it], {}, d)).duplicates[0]!);
    expect(await texts(await store(on('w', 'want', 6, { project: 'Shed', tags: ['garden'] })), cart(4))).toEqual(['On the list: 6 · Shed · garden · Want. This cart: 4.']);
    expect(await texts(await store(on('w', 'want', 6)), page(4))).toEqual(['On the list: 6 · no project · Want. This page: 4.']);
    expect(await texts(await store(on('w', 'want', 6), on('c', 'in-cart', 1)), cart(4))).toEqual(['On the list: 1 · no project · In cart', 'On the list: 6 · no project · Want', 'This cart: 4.']);
  });
  it('after a save', () => {
    const it0 = cart(1), saved = (n: number, merged: number) => Array.from({ length: n }, (_, i) => ({ item: it0, merged: i < merged })), same = (n: number, unused = false) => Array.from({ length: n }, () => ({ item: it0, unused }));
    const text = (s: ReturnType<typeof saved>, k: ReturnType<typeof same>, cart = true, on?: string) => savedText({ saved: s, same: k }, cart, on);
    expect(text(saved(1, 0), [])).toBe('Saved 1');
    expect(text(saved(2, 1), [], false, 'Company')).toBe('Saved 2 to Company (1 merged with existing)');
    expect(text(saved(2, 2), same(1))).toBe('Saved 2 (2 updated). 1 was In cart already, with the same number.');
    expect(text([], same(2))).toBe('Nothing to change: the same number is In cart already.');
    expect(text([], same(1, true), true, 'Company')).toBe('Nothing to change: the same number is In cart already on Company. The project, tags or notes you chose were not added to it.');
  });
});
