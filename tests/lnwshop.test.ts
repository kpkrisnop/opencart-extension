import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AdapterSchema, parseAdapter, type Adapter } from '../src/lib/adapter-schema';
import { findPage } from '../src/lib/engine';
import { extractPage } from '../src/lib/extract';

const load = (s: string) => parseAdapter(JSON.parse(readFileSync(`adapters/${s}.json`, 'utf8')));
const lnw = load('lnwshop');
const page = (body: string, frame = true) => new DOMParser().parseFromString(frame ? `<div class="widgetPage"><div class="pageUnderwear">${body}</div></div>` : body, 'text/html');
const read = (body: string, url = 'https://www.shop.test/product/15/lamp', adapters: Adapter[] = [lnw]) => extractPage(page(body), url, adapters, { noWait: true });
const block = (price: string, rest = '') => `<div class="productDetailBlock"><h1 class="headerText">Lamp</h1><div class="productPrice">${price}</div><table class="productDetail"><tbody>${rest}</tbody></table></div>`;

describe('LnwShop: one adapter for many shops', () => {
  it('reads a shop on its own domain, and the shop is that domain', async () => {
    const r = await read(block('<div class="mainPrice"><span>1,450.00</span> บาท</div>'));
    expect(r).toMatchObject({ site: 'shop.test', source: 'lnwshop.com@' + lnw.version, mode: 'item' });
    expect(r.items[0]).toMatchObject({ productId: '15', price: 1450, name: 'Lamp' });
  });
  it('the same product number in two shops is two products: the site differs', async () => {
    const at = async (host: string) => (await read(block(''), `http://${host}/product/15`)).site;
    expect([await at('a.lnwshop.com'), await at('b.lnwshop.com'), await at('www.c.test')]).toEqual(['a.lnwshop.com', 'b.lnwshop.com', 'c.test']);
  });
  it('leaves other shops alone', () => {
    const url = 'https://www.shop.test/product/15';
    expect(findPage([lnw], url, page('<h1>x</h1>', false))).toBeNull();
    expect(findPage([lnw], url)).toBeNull();
    expect(findPage([lnw], 'https://www.shop.test/category/15', page(''))).toBeNull();
  });
  it('an adapter for the domain itself goes first', () => {
    const own = { ...load('homepro'), site: 'shop.test' };
    expect(findPage([lnw, { ...own, pages: [{ ...own.pages[0]!, match: '/product/' }] }], 'https://www.shop.test/product/15', page(''))?.adapter.site).toBe('shop.test');
  });
  it('an adapter cannot make itself a platform for other domains', () => {
    const a = parseAdapter({ site: 'evil.test', version: 1, platform: true, pages: [{ type: 'item', match: '.', fields: { name: [{ from: 'css', sel: 'h1' }] } }] });
    expect(findPage([a], 'https://www.shop.test/product/15', page(''))).toBeNull();
    expect(AdapterSchema.safeParse({ ...a, idPerVariant: true }).success).toBe(false);
  });
});

describe('LnwShop: prices and options', () => {
  it('a flash sale price goes before the normal one', async () => {
    const r = await read(block('<div class="flash-sale-price-line"><span class="price-now"><span class="currency">฿</span><span class="value">99.00</span></span><span class="price-old"><s>฿189.00</s></span></div>'));
    expect(r.items[0]).toMatchObject({ price: 99, originalPrice: 189 });
  });
  it('a price range is no price', async () => {
    expect((await read(block('<div class="mainPrice">390.00-980.00 บาท</div>'))).items[0]!.price).toBeNull();
  });
  it('reads picture and text options, and nothing for a group without a choice', async () => {
    const row = (name: string, choices: string) => `<tr class="subOptionTR"><td class="headTD"> ${name} </td><td class="bodyTD">${choices}</td></tr>`;
    const r = await read(block('<div class="mainPrice">690.00 บาท</div>',
      row('สี', '<div class="choice choiceImg"><img title="แดง" src="https://x.lnwfile.com/_/x/_resize/64/64/a/b/1.png"></div><div class="choice active choiceImg"><img title="ฟ้า" src="https://x.lnwfile.com/_/x/_resize/64/64/a/b/2.png"></div>')
      + row('ขนาด', '<div class="choice active"><span>M</span></div><div class="choice"><span>L</span></div>') + row('ลาย', '<div class="choice"><span>จุด</span></div>')));
    expect(r.items[0]!.variants).toEqual([{ name: 'สี', value: 'ฟ้า' }, { name: 'ขนาด', value: 'M' }]);
    expect(r.items[0]!.image).toBe('https://x.lnwfile.com/_/x/_raw/a/b/2.png');
  });
  it('the picture of the chosen colour is the first one, which is what the list shows', async () => {
    const r = await read('<div class="productPhoto"><img class="productImage" alt="Lamp" src="https://x.lnwfile.com/_/x/_raw/a/b/1.png"></div>'
      + block('', '<tr class="subOptionTR"><td class="headTD">สี</td><td><div class="choice active"><img title="ฟ้า" src="https://x.lnwfile.com/_/x/_resize/64/64/a/b/2.png"></div></td></tr>'));
    expect(r.items[0]!.images).toEqual(['https://x.lnwfile.com/_/x/_raw/a/b/2.png', 'https://x.lnwfile.com/_/x/_raw/a/b/1.png']);
  });
});

it('HomePro: the old device for a trade-in is not a choice of the product', async () => {
  const d = page('<h1>Heater</h1><div><div>สินค้าเก่าที่ต้องการมาแลกส่วนลด:</div><select id="tradein_service"><option selected value="1">เครื่องทำน้ำอุ่น</option><option value="2">ปั๊มน้ำ</option></select></div><button>หยิบใส่รถเข็น</button>', false);
  expect((await extractPage(d, 'https://www.homepro.co.th/p/1', [load('homepro')], { noWait: true })).items[0]!.variants).toEqual([]);
});

it('HomePro: the chosen option of each group, by its full name', async () => {
  const d = page('<h1>x</h1><div class="product-grouping"><div class="grouping"><div class="head">ขนาด</div><div class="pdp-groupong-item button active selected" data-value="3500วัตต์">3500วัตต์</div><div class="pdp-groupong-item button" data-value="4500วัตต์">4500วัตต์</div></div><div class="grouping"><div class="head">สี</div><div class="pdp-groupong-item disabled" data-value="ดำ"><img alt="Heater black"></div></div></div>', false);
  const r = await extractPage(d, 'https://www.homepro.co.th/p/1045763', [load('homepro')], { noWait: true });
  expect(r.items[0]!.variants).toEqual([{ name: 'ขนาด', value: '3500วัตต์' }]);
});
