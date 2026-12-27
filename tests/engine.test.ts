import { describe, expect, it } from 'vitest';
import { AdapterSchema, type Adapter } from '../src/lib/adapter-schema';
import { getPath, readField, runPage, waitForSelector } from '../src/lib/engine';
import { extractPage } from '../src/lib/extract';

const HTML = `<html><head>
<meta property="og:title" content="OG Name"><meta name="price" content="9.99">
<script type="application/ld+json">{"@graph":[{"@type":"Organization","name":"Org"},{"@type":["Product"],"name":"LD Name","image":["/a.jpg","/b.jpg"],"offers":[{"price":"1,250.00","priceCurrency":"THB"}]}]}</script>
<script type="application/ld+json">{ invalid</script>
<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"product":{"sku":"SKU-1","variants":[{"label":"Red"}]}}}}</script>
<script>window.state = {"price": 77};</script>
</head><body>
<h1 class="t"> Heading   Name </h1>
<div class="price">฿1,100</div>
<ul><li class="opt on">Red</li><li class="opt on">XL</li><li class="opt">S</li></ul>
<p class="stock">Stock: 12 left</p>
<a class="lnk" href="/item/55.html?ref=x">link</a>
<div class="cart">
  <div class="r"><a href="/item/1.html">One</a><span class="p">฿10</span><input class="q" value="2"></div>
  <div class="r"><a href="/item/2.html">Two</a><span class="p">฿20.50</span><input class="q" value="1"></div>
  <div class="r"><span class="p">junk row</span></div>
</div>
</body></html>`;
const URL_ = 'https://shop.test/item/55.html?x=1';
const doc = () => new DOMParser().parseFromString(HTML, 'text/html');
const ctx = () => ({ doc: doc(), url: URL_, root: doc() as Document | Element });
const one = (field: any, src: any) => { const c = ctx(); c.root = c.doc; return readField(field, [src], c); };

describe('sources', () => {
  it('css text, attr (absolute), all + join', () => {
    expect(one('name', { from: 'css', sel: 'h1' })).toBe('Heading Name');
    expect(one('url', { from: 'css', sel: 'a.lnk', attr: 'href' })).toBe('https://shop.test/item/55.html?ref=x');
    expect(one('variants', { from: 'css', sel: '.opt.on', all: true })).toEqual([{ name: null, value: 'Red' }, { name: null, value: 'XL' }]);
    expect(one('seller', { from: 'css', sel: '.opt.on', all: true, join: ', ' })).toBe('Red, XL');
  });
  it('jsonld path through @graph, arrays take first, all keeps list', () => {
    expect(one('name', { from: 'jsonld', path: 'name' })).toBe('LD Name');
    expect(one('price', { from: 'jsonld', path: 'offers.price' })).toBe(1250);
    expect(one('images', { from: 'jsonld', path: 'image', all: true })).toEqual(['https://shop.test/a.jpg', 'https://shop.test/b.jpg']);
    expect(one('seller', { from: 'jsonld', path: 'name', type: 'Organization' })).toBe('Org');
  });
  it('meta, script-json (sel and pattern), text-regex, url, const', () => {
    expect(one('name', { from: 'meta', name: 'og:title' })).toBe('OG Name');
    expect(one('sku', { from: 'script-json', sel: '#__NEXT_DATA__', path: 'props.pageProps.product.sku' })).toBe('SKU-1');
    expect(one('variants', { from: 'script-json', sel: '#__NEXT_DATA__', path: 'props.pageProps.product.variants[0].label' })).toEqual([{ name: null, value: 'Red' }]);
    expect(one('price', { from: 'script-json', pattern: 'window\\.state = (\\{.*?\\});', path: 'price' })).toBe(77);
    expect(one('qty', { from: 'text-regex', sel: '.stock', pattern: '(\\d+) left' })).toBe(12);
    expect(one('productId', { from: 'url', pattern: '/item/(\\d+)' })).toBe('55');
    expect(one('currency', { from: 'const', value: 'THB' })).toBe('THB');
  });
  it('css pair gives one entry per group, skipping groups with nothing selected', () => {
    const d = new DOMParser().parseFromString('<div class="g"><b>Size</b><i class="on">M</i></div><div class="g"><b>Color</b><i class="on">Red</i></div><div class="g"><b>Extra</b></div>', 'text/html');
    expect(readField('variants', [{ from: 'css', sel: '.g', all: true, pair: { label: 'b', value: '.on' } }], { doc: d, url: URL_, root: d })).toEqual([{ name: 'Size', value: 'M' }, { name: 'Color', value: 'Red' }]);
  });
  it('css closest climbs from the row to an ancestor first', () => {
    const d = new DOMParser().parseFromString('<section class="shop"><b class="sn">Shop A</b><div class="r">x</div></section>', 'text/html');
    const row = d.querySelector('.r')!;
    expect(readField('seller', [{ from: 'css', closest: 'section.shop', sel: '.sn' }], { doc: d, url: URL_, root: row })).toBe('Shop A');
    expect(readField('seller', [{ from: 'css', closest: 'article', sel: '.sn' }], { doc: d, url: URL_, root: row })).toBeNull();
  });
  it('transforms run in order', () => {
    expect(one('productId', { from: 'css', sel: 'a.lnk', attr: 'href', transform: ['strip-query', { re: '/item/(\\d+)', to: 'id-$1' }] })).toBe('id-55');
  });
});

describe('fallback order', () => {
  it('first non-empty source wins; unparseable numbers fall through', () => {
    const c = ctx();
    expect(readField('name', [{ from: 'css', sel: '.missing' }, { from: 'meta', name: 'og:title' }, { from: 'jsonld', path: 'name' }], c)).toBe('OG Name');
    expect(readField('price', [{ from: 'css', sel: 'h1' }, { from: 'css', sel: '.price' }], c)).toBe(1100);
    expect(readField('name', [{ from: 'css', sel: '.missing' }], c)).toBeNull();
  });
});

describe('row mode', () => {
  it('extracts one record per row relative to the row, skipping rows without name/url', () => {
    const rows = runPage({ type: 'cart', match: '.', row: '.cart .r', fields: {
      name: [{ from: 'css', sel: 'a' }],
      url: [{ from: 'css', sel: 'a', attr: 'href' }],
      price: [{ from: 'css', sel: '.p' }],
      qty: [{ from: 'css', sel: 'input.q', attr: 'value' }],
    } }, doc(), URL_);
    expect(rows).toEqual([
      { name: 'One', url: 'https://shop.test/item/1.html', price: 10, qty: 2 },
      { name: 'Two', url: 'https://shop.test/item/2.html', price: 20.5, qty: 1 },
    ]);
  });
});

describe('getPath', () => {
  it('handles indexes and implicit first element', () => {
    expect(getPath({ a: [{ b: [{ c: 1 }, { c: 2 }] }] }, 'a.b[1].c')).toBe(2);
    expect(getPath({ a: [{ b: 5 }] }, 'a.b')).toBe(5);
    expect(getPath({}, 'a.b')).toBeUndefined();
  });
});

describe('waitFor', () => {
  it('resolves once the selector appears, or false on timeout', async () => {
    const d = doc();
    setTimeout(() => d.body.insertAdjacentHTML('beforeend', '<b class="late">x</b>'), 200);
    expect(await waitForSelector(d, '.late', 2000)).toBe(true);
    expect(await waitForSelector(d, '.never', 300)).toBe(false);
  });
  it('extractPage waits for the price on SPA pages', async () => {
    const d = new DOMParser().parseFromString('<h1>Spa</h1>', 'text/html');
    setTimeout(() => d.body.insertAdjacentHTML('beforeend', '<i class="pr">฿5</i>'), 200);
    const a: Adapter = { site: 'spa.test', version: 1, pages: [{ type: 'item', match: 'spa\\.test', waitFor: { sel: '.pr', timeout: 2000 }, fields: { price: [{ from: 'css', sel: '.pr' }] } }] };
    const r = await extractPage(d, 'https://spa.test/p/1', [a]);
    expect(r.items[0]!.price).toBe(5);
  });
});

describe('extractPage', () => {
  it('adapter item fields override generic, generic fills the gaps', async () => {
    const a: Adapter = { site: 'shop.test', version: 2, pages: [{ type: 'item', match: '^https://shop\\.test/item/', fields: { name: [{ from: 'css', sel: 'h1' }], productId: [{ from: 'url', pattern: '/item/(\\d+)' }] } }] };
    const r = await extractPage(doc(), URL_, [a]);
    expect(r).toMatchObject({ mode: 'item', site: 'shop.test', source: 'shop.test@2', verified: true });
    expect(r.items[0]).toMatchObject({ name: 'Heading Name', productId: '55', price: 1250, currency: 'THB', image: 'https://shop.test/a.jpg', qty: null }); // no quantity on the page: not invented
    expect(r.missing[0]).toEqual([]);
  });
  it('falls back to generic with no adapter and reports missing required fields', async () => {
    const r = await extractPage(new DOMParser().parseFromString('<title>T</title><p>x</p>', 'text/html'), 'https://x.test/a', []);
    expect(r.source).toBe('generic');
    expect(r.items[0]!.name).toBe('T');
    expect(r.missing[0]).toEqual(['price']);
  });
});

describe('adapter schema', () => {
  it('rejects bad adapters with useful messages', () => {
    const bad = AdapterSchema.safeParse({ site: 'x', version: 1, pages: [{ type: 'cart', match: '(', fields: { name: [{ from: 'jsonld' }], bogus: [] } }] });
    expect(bad.success).toBe(false);
    const msg = JSON.stringify(bad.error!.issues);
    expect(msg).toMatch(/needs \\"path\\"/);
    expect(msg).toMatch(/cart page needs/);
    expect(msg).toMatch(/bad match regex/);
  });
});
