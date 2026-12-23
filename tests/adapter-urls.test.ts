import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseAdapter } from '../src/lib/adapter-schema';
import { extractPage, sourceLabel } from '../src/lib/extract';

const load = (s: string) => parseAdapter(JSON.parse(readFileSync(`adapters/${s}.json`, 'utf8')));
const blank = () => new DOMParser().parseFromString('<h1>x</h1>', 'text/html');

it('the popup says when a page type has no saved sample', () => {
  expect(sourceLabel({ site: 's.test', source: 's.test@1', verified: false })).toBe('s.test · s.test@1 (unverified)');
  expect(sourceLabel({ site: 's.test', source: 's.test@1', verified: true })).toBe('s.test · s.test@1');
});

describe('item URL forms give the same id as the cart row', () => {
  it('shopee: slug -i.<shop>.<item> and /product/<shop>/<item>', async () => {
    const a = load('shopee');
    const r1 = await extractPage(blank(), 'https://shopee.co.th/%E0%B8%97%E0%B9%88%E0%B8%AD-i.15047709.29918815357?sp_atk=x', [a], { noWait: true });
    const r2 = await extractPage(blank(), 'https://shopee.co.th/product/15047709/29918815357', [a], { noWait: true });
    for (const r of [r1, r2]) {
      expect(r.mode).toBe('item');
      expect(r.items[0]).toMatchObject({ productId: '15047709.29918815357', url: 'https://shopee.co.th/product/15047709/29918815357' });
    }
  });
  it('aliexpress: th. mirror and www give the canonical url', async () => {
    const r = await extractPage(blank(), 'https://th.aliexpress.com/item/1005003299332198.html?spm=x', [load('aliexpress')], { noWait: true });
    expect(r.items[0]).toMatchObject({ productId: '1005003299332198', url: 'https://www.aliexpress.com/item/1005003299332198.html' });
  });
  it('thaiwatsadu cart reads the id from a product slug', async () => {
    const d = new DOMParser().parseFromString('<a href="/th/product/%E0%B8%97-PVC-60434030"><div class="font-bold leading-4"><span>SCG</span><span>ท่อ PVC</span></div><input aria-label="Quantity" value="2"><div class="text-right"><div class="text-primary">รวม 116</div></div></a>', 'text/html');
    const r = await extractPage(d, 'https://www.thaiwatsadu.com/th/cart', [load('thaiwatsadu')], { noWait: true });
    expect(r.mode).toBe('cart');
    expect(r.items[0]).toMatchObject({ productId: '60434030', price: 58, qty: 2, name: 'ท่อ PVC' });
  });
});
