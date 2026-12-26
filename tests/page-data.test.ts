// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { AdapterSchema, type Adapter, type PageData } from '../src/lib/adapter-schema';
import { extractPage } from '../src/lib/extract';
import { nameFits, readPageData, type PageDataAsk, type PageDataRow } from '../src/lib/page-data';
import { reportFiles } from '../src/lib/report';

/** As Chrome runs it: only its text goes into the page, so anything from outside the function would be missing. */
const read = (doc: Document, ask: PageDataAsk): PageDataRow[] => new Function('document', 'ask', `return (${readPageData})(ask)`)(doc, ask);

interface Product { name: string; item?: any; /** The name on the page, when it is another one. */ shown?: string }
interface Order { id: string; order?: any; products: Product[]; status?: string }
/** A page of orders with made-up fibers: img -> row -> component with props.item -> card -> component with props.order -> list. */
function page(orders: Order[], up = 5): Document {
  const doc = new DOMParser().parseFromString('<ul></ul>', 'text/html'), ul = doc.querySelector('ul')!;
  const root = { stateNode: ul, memoizedProps: { orders }, return: { stateNode: null, memoizedProps: null, return: null } };
  for (const o of orders) {
    const li = ul.appendChild(doc.createElement('li'));
    li.innerHTML = `<i>${o.status ?? 'Done'}</i><a href="/order/${o.id}?x=1"></a>`;
    const card = { stateNode: li, memoizedProps: {}, return: { stateNode: null, memoizedProps: { order: o.order }, return: root } };
    for (const p of o.products) {
      const div = li.lastElementChild!.appendChild(doc.createElement('div'));
      div.innerHTML = `<img src="/i.jpg"><b>${p.shown ?? p.name}</b><u>2</u>`;
      let fiber: any = { stateNode: null, memoizedProps: { item: p.item ?? { name: p.name, shop_id: 1, item_id: 2 } }, return: card };
      for (let i = 0; i < up; i++) fiber = { stateNode: i ? null : div, memoizedProps: { className: 'x' }, return: fiber };
      (div.querySelector('img') as any).__reactFiber$abc = { stateNode: div.querySelector('img'), memoizedProps: { src: '/i.jpg' }, return: fiber };
    }
  }
  return doc;
}
const data: PageData = { start: 'img', take: [{ prop: 'item', read: { name: 'name', shop: 'shop_id', item: 'item_id' } }, { read: { seen: 'shipping.info.time' } }] };
const ask: PageDataAsk = { row: 'a > div', ...data };
const item = (name: string, item_id: unknown = 2, more = {}) => ({ name, shop_id: 1, item_id, ...more });
const delivered = (time: unknown) => ({ shipping: { info: { time, driver: 'A Driver', phone: 'secret' } } });

describe('reading the memory of a page', () => {
  it('gives the named values of each row and nothing else; two products of one order share its delivery', () => {
    const doc = page([{ id: '1', order: delivered(1796083200), products: [{ name: 'Lamp', item: item('Lamp', 11, { buyer: 'B' }) }, { name: 'Bulb', item: item('Bulb', 12) }] }, { id: '2', order: { shipping: null }, products: [{ name: 'Pipe' }] }]);
    const before = doc.documentElement.outerHTML;
    expect(read(doc, ask)).toEqual([
      { link: '/order/1?x=1', values: { name: 'Lamp', shop: 1, item: 11, seen: 1796083200 } },
      { link: '/order/1?x=1', values: { name: 'Bulb', shop: 1, item: 12, seen: 1796083200 } },
      { link: '/order/2?x=1', values: { name: 'Pipe', shop: 1, item: 2 } },
    ]);
    expect(doc.documentElement.outerHTML).toBe(before);
  });
  it('never climbs to what holds another order', () => {
    const doc = page([{ id: '1', products: [{ name: 'Lamp' }] }, { id: '2', products: [{ name: 'Pipe' }] }]);
    const img: any = doc.querySelector('img');
    let top = img.__reactFiber$abc;
    while (top.return) top = top.return;
    top.memoizedProps = { order: delivered(5) }; // above the list
    expect(read(doc, ask).map((r) => r.values.seen)).toEqual([undefined, undefined]);
  });
  it('wrong shapes, getters that throw, cycles and huge values give less, never an error', () => {
    const thrower = Object.defineProperty({}, 'name', { enumerable: true, get() { throw new Error('page'); } });
    const bad = [null, 'text', 7, [], {}, thrower, item('Lamp', { deep: 1 }), item('Lamp', NaN), item('Lamp', Infinity), item('Lamp', () => 1), item('Lamp', null)];
    for (const x of bad) expect(read(page([{ id: '1', order: x, products: [{ name: 'Lamp', item: x ?? undefined }] }]), ask)[0]!.values).toEqual(x === null ? { name: 'Lamp', shop: 1, item: 2 } : {});
    expect(String(read(page([{ id: '1', products: [{ name: 'Lamp', item: item('x'.repeat(1e6)) }] }]), ask)[0]!.values.name)).toHaveLength(500);

    const loop = page([{ id: '1', products: [{ name: 'Lamp' }] }]), fiber = (loop.querySelector('img') as any).__reactFiber$abc;
    fiber.return = { memoizedProps: { item: thrower }, return: fiber };
    expect(read(loop, ask)[0]!.values).toEqual({});
    const self: any = { shipping: {} };
    self.shipping.info = self;
    expect(read(page([{ id: '1', order: self, products: [{ name: 'Lamp' }] }]), ask)[0]!.values).toEqual({ name: 'Lamp', shop: 1, item: 2 });

    const broken = page([{ id: '1', products: [{ name: 'Lamp' }] }]);
    Object.defineProperty((broken.querySelector('img') as any).__reactFiber$abc, 'return', { get() { throw new Error('page'); } });
    expect(read(broken, ask)).toEqual([{ link: '/order/1?x=1', values: {} }]);
    expect(read(page([{ id: '1', products: [{ name: 'Lamp' }] }]), { ...ask, row: '[' })).toEqual([]);
    expect(read(page([{ id: '1', products: [{ name: 'Lamp' }] }]), { ...ask, start: 'video' })).toEqual([{ link: '/order/1?x=1', values: {} }]);
  });
  it('at most 500 rows', () => {
    expect(read(page([{ id: '1', products: Array.from({ length: 600 }, () => ({ name: 'Lamp' })) }]), ask)).toHaveLength(500);
  });
});

it('a cut name fits the whole one, a short stem or another name does not', () => {
  expect(nameFits('Stainless pipe 304 seaml...', 'Stainless  pipe 304 seamless')).toBe(true);
  expect(nameFits('Stainless pipe 304 seamless', 'Stainless pipe 304…')).toBe(true);
  expect(nameFits('Stainless pipe 304 sea...', 'Stainless pipe 304...')).toBe(true);
  expect(nameFits('Lamp...', 'Lamp shade')).toBe(false);
  expect(nameFits('Stainless pipe', 'Stainless pipe 304')).toBe(false);
});

const adapter = (o: object = {}): Adapter => AdapterSchema.parse({ site: 's.test', version: 1, pages: [{
  type: 'orders', match: '/orders', row: 'a > div', data, status: { leaveOut: 'cancelled|refunded', done: 'done' },
  fields: {
    name: [{ from: 'css', sel: 'b' }], qty: [{ from: 'css', sel: 'u' }], image: [{ from: 'css', sel: 'img', attr: 'src' }],
    productId: [{ from: 'page-data', keys: ['shop', 'item'] }], url: [{ from: 'page-data', keys: ['item'], transform: [{ re: '^(\\d+)$', to: '/p/$1' }, 'abs-url'] }],
    orderId: [{ from: 'css', closest: 'a', attr: 'href', transform: [{ re: 'order/(\\d+)' }] }], orderSeen: [{ from: 'page-data', keys: ['seen'] }], orderStatus: [{ from: 'css', closest: 'li', sel: 'i' }],
  }, ...o }] });
const URL_ = 'https://s.test/orders';
/** Both reads, as the popup does them. change: what the page does in between. */
async function both(doc: Document, change?: () => void, a = adapter()) {
  const first = await extractPage(doc, URL_, [a], { noWait: true });
  const rows = read(doc, first.ask!);
  change?.();
  return extractPage(doc, URL_, [a], { noWait: true, data: { source: first.source, rows } });
}

describe('a page of orders', () => {
  const two = () => page([{ id: '71', order: delivered(1796083200), products: [{ name: 'Lamp', item: item('Lamp', 11) }, { name: 'Bulb', item: item('Bulb', 12) }] }, { id: '72', status: 'On its way', products: [{ name: 'Pipe' }] }]);
  it('one row for each product, with its order', async () => {
    const r = await both(two());
    expect([r.mode, r.source, r.leftOut]).toEqual(['orders', 's.test@1', 0]);
    expect(r.items.map((e) => [e.name, e.productId, e.url, e.qty, e.orderId, e.orderSeen, e.orderStatus, e.orderDone])).toEqual([
      ['Lamp', '1.11', 'https://s.test/p/11', 2, '71', '2026-12-01T00:00:00.000Z', 'Done', true],
      ['Bulb', '1.12', 'https://s.test/p/12', 2, '71', '2026-12-01T00:00:00.000Z', 'Done', true],
      ['Pipe', '1.2', 'https://s.test/p/2', 2, '72', undefined, 'On its way', false],
    ]);
  });
  it('without page data, or with that of another reader, no id is made up', async () => {
    const doc = two(), rows = read(doc, ask);
    for (const opts of [{}, { data: { source: 's.test@2', rows } }]) {
      const r = await extractPage(doc, URL_, [adapter()], { noWait: true, ...opts });
      expect(r.items.map((e) => [e.name, e.productId, e.url])).toEqual([['Lamp', null, null], ['Bulb', null, null], ['Pipe', null, null]]);
      expect(r.ask).toEqual(ask);
    }
  });
  it('a row that changed between the two reads gets nothing from the data', async () => {
    const doc = two(), $ = (s: string) => doc.querySelectorAll(s);
    const names = await both(doc, () => { $('b')[0]!.textContent = 'Desk'; });
    expect(names.items.map((e) => e.productId)).toEqual([null, '1.12', '1.2']);
    const doc2 = two();
    const order = await both(doc2, () => doc2.querySelectorAll('a')[1]!.setAttribute('href', '/order/99'));
    expect(order.items.map((e) => e.productId)).toEqual(['1.11', '1.12', null]);
    const doc3 = two();
    const gone = await both(doc3, () => doc3.querySelector('li')!.remove());
    expect(gone.items.map((e) => [e.name, e.productId])).toEqual([['Pipe', null]]);
  });
  it('an order number in the data must be the one on the page', async () => {
    const a = adapter({ data: { ...data, take: [...data.take, { prop: 'order', read: { orderId: 'id' } }] } });
    const doc = page([{ id: '71', order: { id: 71 }, products: [{ name: 'Lamp' }] }, { id: '72', order: { id: 79 }, products: [{ name: 'Pipe' }] }]);
    expect((await both(doc, undefined, a)).items.map((e) => e.productId)).toEqual(['1.2', null]);
  });
  it('cancelled and refunded orders are left out, and counted', async () => {
    const r = await both(page([{ id: '1', status: 'Cancelled', products: [{ name: 'A' }, { name: 'B' }] }, { id: '2', products: [{ name: 'Lamp' }] }, { id: '3', status: 'Refunded', products: [{ name: 'C' }] }]));
    expect([r.items.map((e) => e.name), r.leftOut]).toEqual([['Lamp'], 2]); // A and B are one order
  });
  it('a report has nothing from the page data, only which rows had none', async () => {
    const r = await both(page([{ id: '1', order: delivered(1796083200), products: [{ name: 'Lamp', item: item('Lamp', 987654) }, { name: 'Bulb', item: 'x' }] }]));
    const files = reportFiles(r, '<p>', '2026-12-21T00:00:00.000Z'), all = files.map((f) => f.text).join();
    expect(files.map((f) => f.name)).toEqual(['orders.html', 'orders.expected.json', 'orders.meta.json']);
    expect(JSON.parse(files[1]!.text)).toHaveLength(2);
    expect(JSON.parse(files[2]!.text).rowsWithoutProduct).toEqual([2]);
    expect(all).not.toMatch(/987654|2026-12-01|Driver|secret/);
  });
  it('the schema refuses a page that would record too much or twice', () => {
    const says = (o: object) => { const base = adapter().pages[0]!; return JSON.stringify(AdapterSchema.safeParse({ site: 's.test', version: 1, pages: [{ ...base, ...o }] }).error?.issues.map((i) => i.message) ?? 'ok'); };
    const { orderId, ...noOrder } = adapter().pages[0]!.fields;
    expect(says({})).toBe('"ok"');
    expect(says({ fields: noOrder })).toContain('needs the field \\"orderId');
    expect(says({ status: undefined })).toContain('needs \\"status');
    expect(says({ status: { leaveOut: '(', done: '' } })).toContain('bad leaveOut regex');
    expect(says({ row: undefined })).toContain('orders page needs \\"row');
    expect(says({ data: { start: 'img', take: [{ read: { shop: 'a', item: 'b', seen: 'c' } }] } })).toContain('needs \\"name');
    expect(says({ data: undefined })).toContain('which \\"data\\" does not take');
    expect(says({ type: 'cart' })).toContain('only on an orders page');
  });
});
