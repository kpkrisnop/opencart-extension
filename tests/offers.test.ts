import { describe, expect, it } from 'vitest';
import { extractPage } from '../src/lib/extract';

// A shop without an adapter that lists an offer for each variant. The price of another variant must never stand beside the chosen one.
const SHOP = 'https://shop.example/products/pipe';
const ld = (o: object) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`;
const read = async (body: string, url = SHOP + '?variant=2') => {
  const r = await extractPage(new DOMParser().parseFromString('<title>Pipe</title><h1>Pipe</h1>' + body, 'text/html'), url, []);
  return { ...r.items[0]!, missing: r.missing[0]! };
};
const offer = (n: number, price: string | number, more: object = {}) => ({ '@type': 'Offer', price, priceCurrency: 'THB', url: `${SHOP}?variant=${n}`, ...more });
const product = (offers: unknown) => ld({ '@type': 'Product', name: 'Pipe', offers });
const two = [offer(1, 100), offer(2, 900)];
/** What the same page says elsewhere: the price of the first variant. */
const OG = '<meta property="og:price:amount" content="100"><meta property="og:price:currency" content="THB">';
const META = '<meta property="product:price:amount" content="100">';
const MICRO = '<div itemscope itemtype="https://schema.org/Product"><div itemprop="offers" itemscope itemtype="https://schema.org/Offer"><meta itemprop="price" content="100"></div></div>';

const variant = (n: number, price: number, more: object = {}) => ({ '@type': 'Product', '@id': `${SHOP}?variant=${n}#variant`, name: 'Pipe ' + n, offers: offer(n, price), ...more });
const own = (n: number) => ({ sku: 'SKU' + n, image: `https://shop.example/${n}.jpg`, url: `${SHOP}?variant=${n}` });
const forms: [string, string][] = [
  ['a list of offers', product(two)],
  ['an AggregateOffer with its offers', product({ '@type': 'AggregateOffer', lowPrice: 100, highPrice: 900, offers: two })],
  ['a ProductGroup', ld({ '@type': 'ProductGroup', name: 'Pipe', hasVariant: [variant(1, 100), variant(2, 900)] })],
  ['a ProductGroup with the address on the variant', ld({ '@type': 'ProductGroup', hasVariant: [1, 2].map((n) => ({ '@type': 'Product', url: `${SHOP}?variant=${n}`, offers: { price: n === 1 ? 100 : 900 } })) })],
  ['a ProductGroup that names its variants', ld({ '@graph': [variant(1, 100), variant(2, 900), { '@type': 'ProductGroup', hasVariant: [1, 2].map((n) => ({ '@id': `${SHOP}?variant=${n}#variant` })) }] })],
  ['variants that name their ProductGroup', ld({ '@graph': [variant(1, 100, { isVariantOf: { '@id': '#g' } }), variant(2, 900, { isVariantOf: { '@id': '#g' } }), { '@type': 'ProductGroup', '@id': '#g' }] })],
];

describe.each(forms)('several prices in %s', (_, html) => {
  const page = html + OG + META + MICRO;
  it('takes the offer with the address of the page, also with tracking parameters', async () => {
    expect((await read(page)).price).toBe(900);
    expect((await read(page, SHOP + '?utm_source=x&variant=2&fbclid=y#top')).price).toBe(900);
    expect((await read(page, SHOP + '?variant=1')).price).toBe(100);
  });
  it.each([SHOP, SHOP + '?variant=3', SHOP + '?variant=2&size=xl'])('asks when no offer has the address %s', async (url) => {
    const e = await read(page, url);
    expect(e.price).toBeNull();
    expect(e.missing).toEqual(['price']);
  });
});

describe('whose price it is', () => {
  const other = { '@type': 'Product', name: 'Other', offers: { price: 50, url: 'https://shop.example/products/other' } };
  it.each([
    ['a ProductGroup', { '@type': 'ProductGroup', name: 'Others', hasVariant: [other] }],
    ['a variant of something', { ...other, isVariantOf: { '@id': '#others' } }],
  ])('%s that is another product changes nothing', async (_, node) => {
    const page = (offers?: object) => ld({ '@graph': [{ '@type': 'Product', name: 'Pipe', offers }, node] });
    expect(await read(page() + META.replace('100', '500'), SHOP)).toMatchObject({ name: 'Pipe', price: 500, url: SHOP });
    expect(await read(page({ price: 500 }), SHOP)).toMatchObject({ name: 'Pipe', price: 500, url: SHOP });
  });
  it('a group of this page counts, also when nothing links the product to it', async () => {
    const group = { '@type': 'ProductGroup', hasVariant: [[variant(1, 100), variant(2, 900)]] };
    expect(await read(ld({ '@graph': [{ '@type': 'Product', name: 'Pipe', offers: { price: 100 } }, group] }))).toMatchObject({ name: 'Pipe', price: 900 });
  });
  it('variants count when their group stands only inside them', async () => {
    for (const isVariantOf of [{ '@id': '#g' }, { '@type': 'ProductGroup', productGroupID: 'g' }])
      expect((await read(ld([variant(1, 100, { isVariantOf }), variant(2, 900, { isVariantOf })]) + OG)).price).toBe(900);
  });
  it.each([
    ['named by the group', {}, { '@type': 'ProductGroup', hasVariant: [1, 2].map((n) => ({ '@id': `${SHOP}?variant=${n}#variant` })) }],
    ['that name the group', { isVariantOf: { '@id': '#g' } }, { '@type': 'ProductGroup', '@id': '#g' }],
  ])('variants %s: name, number, picture and link are those of the variant with that price', async (_, more, group) => {
    const page = ld({ '@graph': [variant(1, 100, { ...own(1), ...more }), variant(2, 900, { ...own(2), ...more }), group] });
    expect(await read(page)).toMatchObject({ name: 'Pipe 2', price: 900, ...own(2), productId: 'SKU2' });
    expect(await read(page, SHOP + '?variant=1')).toMatchObject({ name: 'Pipe 1', price: 100, ...own(1), productId: 'SKU1' });
  });
});

describe('which group is that of the page', () => {
  const group = (...hasVariant: object[]) => ({ '@type': 'ProductGroup', hasVariant });
  const at = (path: string, price: number) => ({ '@type': 'Product', offers: { price, url: 'https://shop.example/products/' + path } });
  const OG500 = OG.replace('100', '500');
  it('a group of related products is not, also when the page names no product', async () => {
    expect((await read(ld(group(at('other', 50))) + OG500, SHOP)).price).toBe(500);
    expect((await read(ld(group(at('other', 50), at('more', 60))) + OG500, SHOP)).price).toBe(500);
    expect((await read(ld([group(at('other', 50)), group(variant(1, 100), variant(2, 900))]) + OG)).price).toBe(900);
  });
  it('it is found by its own address and by the canonical one', async () => {
    const sizes = [at('pipe-s', 100), at('pipe-xl', 900)];
    expect((await read(ld({ ...group(...sizes), url: SHOP }) + OG, SHOP)).price).toBeNull();
    expect((await read(ld(group(...sizes)) + OG, SHOP + '-xl')).price).toBe(900);
    const inCollection = 'https://shop.example/collections/all/products/pipe?variant=2';
    expect((await read(`<link rel="canonical" href="${SHOP}">` + ld(group(variant(1, 100), variant(2, 900))) + OG, inCollection)).price).toBeNull();
  });
  it('by its number too, and an empty entry does no harm', async () => {
    const inProductGroupWithID = 'g';
    expect(await read(ld([variant(1, 100, { inProductGroupWithID }), variant(2, 900, { inProductGroupWithID }), { '@type': 'ProductGroup', productGroupID: 'g' }]))).toMatchObject({ name: 'Pipe 2', price: 900 });
    expect(await read(ld({ '@type': 'Product', name: 'Pipe', isVariantOf: [null], offers: { price: 5 } }))).toMatchObject({ name: 'Pipe', price: 5 });
  });
  it.each([[100, 900], [100, 100]])('a variant beside a group with copies of it, prices %i and %i: all is of the chosen one', async (a, b) => {
    const v1 = variant(1, a, own(1)), v2 = variant(2, b, own(2));
    expect(await read(ld([v1, group(v1, v2)]))).toMatchObject({ name: 'Pipe 2', price: b, ...own(2) });
  });
  it('one price for two offers: the link is that of the page', async () => {
    expect((await read(product([offer(1, 100), offer(2, 100)]))).url).toBe(SHOP + '?variant=2');
  });
  it('a Thai address fits in each way to write it', async () => {
    const shop = 'https://shop.example/ท่อ', url = encodeURI(shop);
    const page = product([offer(1, 100, { url: shop + '?v=1' }), offer(2, 900, { url: shop + '?v=2' })]);
    for (const u of [url, url.replace(/%\w\w/g, (x) => x.toLowerCase())]) expect((await read(page, u + '?v=2')).price).toBe(900);
  });
});

describe('several prices', () => {
  it('does not take a list price', async () => {
    const spec = (n: number, price: number) => ({ url: `${SHOP}?variant=${n}`, priceSpecification: [{ priceType: 'https://schema.org/ListPrice', price: 2000 }, { price }] });
    expect((await read(product([spec(1, 1500), spec(2, 1600)]))).price).toBe(1600);
  });
  it('sees prices that stand only in priceSpecification', async () => {
    const spec = (n: number, price: number) => ({ '@type': 'Offer', url: `${SHOP}?variant=${n}`, priceSpecification: [{ price, priceCurrency: 'THB' }] });
    expect(await read(product([spec(1, 100), spec(2, 900)]) + META)).toMatchObject({ price: 900, currency: 'THB' });
    expect((await read(product([spec(1, 100), spec(3, 900)]) + META)).price).toBeNull();
    expect((await read(product(spec(2, 7)) + META)).price).toBe(100); // one offer: read as before
  });
  it('is not misled by an empty high price or an offer without a price', async () => {
    expect((await read(product({ '@type': 'AggregateOffer', lowPrice: 100, highPrice: '0.00' }))).price).toBe(100);
    expect((await read(product({ '@type': 'AggregateOffer', lowPrice: 500, highPrice: 500, offers: [{ price: 500 }, { '@id': '#x' }] }))).price).toBe(500);
    expect((await read(product([offer(1, 100), offer(3, 100), offer(4, '')]))).price).toBe(100);
  });
  it('asks when two offers with the address of the page differ, when they have no address, and when the right one has no price', async () => {
    expect((await read(product([offer(2, 100), offer(2, 900)]) + OG)).price).toBeNull();
    expect((await read(product([{ price: 100 }, { price: 900 }]) + OG)).price).toBeNull();
    expect((await read(product([offer(1, 100), offer(2, '')]) + OG)).price).toBeNull();
  });
  it('asks when only a range is given', async () => {
    expect((await read(product({ '@type': 'AggregateOffer', lowPrice: 100, highPrice: 900 }) + OG)).price).toBeNull();
    expect((await read(product({ '@type': 'AggregateOffer', lowPrice: 100, highPrice: '100.00' }))).price).toBe(100);
  });
  it('takes the currency and the link of the offer it took, and no link of another variant', async () => {
    expect(await read(product([offer(1, 100), offer(2, 900, { priceCurrency: 'USD' })]))).toMatchObject({ price: 900, currency: 'USD', url: SHOP + '?variant=2' });
    expect((await read(product(two), SHOP + '?variant=3')).url).toBe(SHOP + '?variant=3');
  });
  it('keeps the currency that all offers share when no price fits', async () => {
    const usd = (n: number, price: number) => offer(n, price, { priceCurrency: 'USD' });
    expect(await read(product([usd(1, 100), usd(3, 900)]))).toMatchObject({ price: null, currency: 'USD' });
    expect((await read(product([usd(1, 100), offer(3, 900)]))).currency).toBeNull();
  });
  it('a list of offers without prices leaves the range', async () => {
    const range = (highPrice: number) => product({ '@type': 'AggregateOffer', lowPrice: 100, highPrice, offers: [{ '@id': '#1' }, { '@id': '#2' }] });
    expect((await read(range(900) + OG)).price).toBeNull();
    expect((await read(range(100))).price).toBe(100);
  });
  it('one price for all needs no address', async () => {
    expect((await read(product([offer(1, 100), offer(3, '100.00')]) + OG)).price).toBe(100);
    expect((await read(ld({ '@type': 'ProductGroup', hasVariant: [variant(1, 100), variant(3, 100)] }))).price).toBe(100);
  });
  it('without a price in JSON-LD the next sources are used as before', async () => {
    expect((await read(product([{ '@type': 'Offer' }, { '@type': 'Offer' }]) + OG)).price).toBe(100);
    expect((await read(ld({ '@type': 'ProductGroup', hasVariant: [{ url: SHOP + '?variant=2' }] }) + META)).price).toBe(100);
    expect((await read(OG)).price).toBe(100);
  });
});
