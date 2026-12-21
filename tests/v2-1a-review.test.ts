import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { emptyExtracted } from '../src/lib/extracted';
import { readField } from '../src/lib/engine';
import { importItems } from '../src/lib/import';
import { toItem } from '../src/lib/merge';
import { reportFiles, sanitizedHtml } from '../src/lib/report';
import type { Item } from '../src/lib/schema';
import { name, open } from './fixtures/v1/database';

// Regression tests for the independent review of step 1a (docs/reviews/v2-1a.md).
const line = (productId: string, o: Partial<Item> = {}): Item => ({ ...toItem({ ...emptyExtracted(), name: 'Item ' + productId, url: 'https://s.test/' + productId, productId, qty: 2, variants: [{ name: 'Size', value: 'M' }] }, { site: 's.test', capturedFrom: 'item', adapterVersion: null }), ...o });
const parse = (html: string) => new DOMParser().parseFromString('<!doctype html><html><head></head><body>' + html + '</body></html>', 'text/html');
const clean = (html: string) => sanitizedHtml(parse(html));

describe('import', () => {
  it('stores times in one format, because the list and the newest line compare them as text', async () => {
    const d = await open(name());
    const it1 = line('1', { updatedAt: 'Dec 10, 2026 06:00:00 GMT+0700', capturedAt: '2026-12-10T06:00:00+07:00', priceHistory: [{ price: 1, at: '2026-12-10T06:00:00+07:00' }] });
    await importItems(JSON.stringify([it1]), d);
    const iso = '2026-12-09T23:00:00.000Z';
    expect(await d.items.get(it1.id)).toMatchObject({ updatedAt: iso, capturedAt: iso, priceHistory: [{ price: 1, at: iso }] });
  });
  it('a product key that belongs to another product is computed again', async () => {
    const d = await open(name());
    const good = line('1');
    await importItems(JSON.stringify([{ ...good, productKey: 's.test:other' }]), d);
    expect((await d.items.get(good.id))!.productKey).toBe(good.productKey);
  });
});

describe('quantity', () => {
  it('a box the shopper emptied is unknown, not its initial 1', () => {
    const doc = parse('<input class="qty" value="1">');
    doc.querySelector('input')!.value = '';
    expect(readField('qty', [{ from: 'css', sel: '.qty', attr: 'value' }], { doc, url: 'https://s.test/', root: doc })).toBeNull();
  });
});

describe('report', () => {
  it.each([
    ['a search as part of the path', '<a href="/th/search/PRIVATE-words">PRIVATE</a>'],
    ['the chosen option of a province box', '<select name="province"><option>A</option><option selected>PRIVATE</option></select>'],
    ['the chosen place inside an encoded link', '<div><img src="/location_pin.svg"><span>พื้นที่ลับ</span></div><a href="/store/' + encodeURIComponent('พื้นที่ลับ') + '">x</a>'],
    ['products picked to compare', '<div><div><a href="/p/PRIVATE-1"><img alt="PRIVATE"></a></div><div>เลือกสินค้าที่ต้องการเปรียบเทียบ</div></div>'],
    ['a house number in a checkout with steps', '<div class="checkout-stepper"><input name="address-no" value="7391"></div>'],
  ])('drops %s', (_what, html) => {
    const out = clean('<main><h1>Hammer</h1></main>' + html);
    expect(out).not.toMatch(/PRIVATE|7391|พื้นที่ลับ/);
    expect(out).not.toContain(encodeURIComponent('พื้นที่ลับ'));
  });
  it('the words searched for are dropped from the page address too', () => {
    const e = { ...emptyExtracted(), url: 'https://s.test/p/1?keyword=PRIVATE%20words&id=5' };
    const files = reportFiles({ mode: 'item', site: 's.test', pageUrl: e.url, source: 'generic', verified: true, items: [e], missing: [[]] }, '', '2026-12-21T00:00:00.000Z');
    expect(files.map((f) => f.text).join()).not.toContain('PRIVATE');
    expect(files[2]!.text).toContain('id=5');
  });
  it.each([
    ['a place name that is part of the product name', '<h1>ราวตากผ้า</h1><script type="application/json">{"branch":"ตาก"}</script><p>ราวตากผ้า</p>', 'ราวตากผ้า</p>'],
    ['product data that page JSON lists per branch', '<h1>Hammer</h1><script type="application/json">{"branchStock":[{"name":"Hammer","currency":"THB"}]}</script><p>Hammer THB</p>', 'Hammer THB</p>'],
    ['cart rows grouped by branch', '<div class="cart-branch"><a href="/p/1"><img src="/i.jpg"></a><p>Hammer</p></div>', '<p>Hammer</p>'],
    ['a product link that remembers a search', '<a href="/products/hammer-i123456.html?search=1">Hammer</a>', '>Hammer</a>'],
  ])('keeps %s', (_what, html, kept) => expect(clean(html)).toContain(kept));
});
