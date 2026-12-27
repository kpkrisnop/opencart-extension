import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { formatSite, testSite } from '../scripts/adapter-test-lib';
import { AdapterSchema, type Adapter } from '../src/lib/adapter-schema';
import { bundled } from '../src/lib/adapters';
import { findPage } from '../src/lib/engine';
import { extractPage, failedText } from '../src/lib/extract';
import { shopRows } from '../src/ui/shops';

// What a wrong or hostile adapter can do. The shops here are invented.
const URL_ = 'https://www.lamps.example/p/1';
const doc = () => new DOMParser().parseFromString('<title>T</title><h1>Lamp</h1><b class="p">50</b><img src="https://cdn.pictures.example/a.jpg"><i>secret note</i>', 'text/html');
const css = (sel: string, more: object = {}) => [{ from: 'css', sel, ...more }];
const adapter = (version: number, fields: object, more: object = {}) =>
  ({ site: 'lamps.example', version, pages: [{ type: 'item', match: '^https://www\\.lamps\\.example/p/', fields, ...more }] }) as Adapter;
const read = (a: Adapter, fallback?: Adapter[]) => extractPage(doc(), URL_, [a], { noWait: true, fallback });

describe('an adapter that fails while reading', () => {
  const good = adapter(1, { name: css('h1'), price: css('.p'), seller: [{ from: 'const', value: 'old reader' }] });
  it.each([
    ['a field', { name: css('h1:::x') }, {}],
    ['a source that would not be reached', { name: [...css('h1'), ...css('h1:::x')] }, {}],
    ['the row', {}, { type: 'cart', row: 'li[' }],
    ['waitFor', {}, { waitFor: '..x' }],
    ['closest', { name: css('h1', { closest: 'a >' }) }, {}],
    ['a pair', { variants: css('h1', { pair: { label: 'b', value: ':::' } }) }, {}],
  ])('bad selector in %s: the bundled one reads the page', async (_, fields, more) => {
    const r = await read(adapter(2, fields, more), [good]);
    expect(r).toMatchObject({ source: 'lamps.example@1', items: [{ name: 'Lamp', price: 50, seller: 'old reader' }], failed: [{ source: 'lamps.example@2', error: expect.stringContaining('bad selector') }] });
    expect(failedText(r)).toBe('lamps.example@2 does not work on this page. lamps.example@1 was used instead. Check the values, and choose Report a problem so it can be fixed.');
  });
  it('without a working one the general reader reads the page', async () => {
    const bad = adapter(2, { name: css('h1:::x') });
    for (const fallback of [undefined, [], [bad], [adapter(1, { name: css('::::') })]]) {
      const r = await read(bad, fallback);
      expect(r).toMatchObject({ source: 'generic', items: [{ name: 'Lamp' }] });
      expect(failedText(r)).toContain('The general reader was used instead.');
    }
  });
  it('an error in the general reader still gives a result, to fill in and to report', async () => {
    const d = doc();
    d.querySelectorAll = () => { throw new Error('odd page'); };
    const r = await extractPage(d, URL_, []);
    expect(r).toMatchObject({ source: 'generic', items: [{ url: URL_, name: null }], failed: [{ source: 'generic', error: 'odd page' }] });
    expect(failedText(r)).toContain('This page could not be read.');
  });
  it('no page for this address is not a failure, and a good read says nothing', async () => {
    const other = { ...good, version: 2, pages: [{ ...good.pages[0]!, match: '/cart$' }] };
    expect(await read(other, [good])).toMatchObject({ source: 'generic' });
    expect(failedText(await read(good))).toBe('');
  });
  it('Settings names the version with the error', () => {
    const st = { downloaded: [adapter(2, { name: css('h1:::x') })], problems: {} };
    expect(shopRows([good], st)[0]).toMatchObject({ version: '2', problem: 'Version 2 has an error. Where it fails, version 1 is used.' });
    expect(shopRows([], st)[0]!.problem).toContain('the general reader is used');
  });
});

describe('the command line and the checks on a pull request', () => {
  const root = mkdtempSync(join(tmpdir(), 'opencart-adapters-'));
  beforeAll(() => {
    mkdirSync(join(root, 'adapters'));
    writeFileSync(join(root, 'adapters/lamps.json'), JSON.stringify(adapter(2, { name: css('h1'), price: css('h1:::x') })));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  it('test:adapter refuses a bad selector, also without a saved page', async () => {
    const r = await testSite(root, 'lamps');
    expect(r.ok).toBe(false);
    expect(formatSite(r)).toContain('bad selector: h1:::x');
  });
  it('opencart validate refuses it', () => {
    const tool = (f: string) => join(process.cwd(), f);
    const r = spawnSync(tool('node_modules/.bin/tsx'), [tool('cli/main.ts'), 'validate', 'lamps'], { cwd: root, encoding: 'utf8' });
    expect(r.stderr).toContain('bad selector: h1:::x');
    expect(r.status).toBe(1);
  });
});

describe('an adapter works only on its own shop', () => {
  const greedy = (match: string) => ({ ...adapter(1, { name: css('h1') }), pages: [{ type: 'item', match, fields: {} }] }) as Adapter;
  it('"." does not take over other shops, also not ones that look alike', () => {
    for (const url of ['https://other.example/p/1', 'https://notlamps.example/', 'https://lamps.example.evil.example/', 'https://evil.example/?u=https://www.lamps.example/p/1', 'https://lamps.example@evil.example/', 'about:blank', ''])
      expect(findPage([greedy('.')], url), url).toBeNull();
    for (const url of ['https://lamps.example/x', 'https://www.lamps.example/x', 'https://th.m.lamps.example:8443/x']) expect(findPage([greedy('.')], url), url).not.toBeNull();
  });
  it('a slow expression is not run on other shops', () => {
    const t = performance.now();
    expect(findPage([greedy('(.+)+!$')], 'https://other.example/' + 'a'.repeat(26))).toBeNull();
    expect(performance.now() - t).toBeLessThan(100);
  });
  it('a shared ending is not a shop', () => {
    const ok = (site: string) => AdapterSchema.safeParse({ ...greedy('.'), site }).success;
    for (const site of ['co.th', 'com.au', 'co.uk', 'com', 'x', 'Lamps.example', 'https://lamps.example', 'lamps.example/x', '']) expect(ok(site), site).toBe(false);
    for (const site of [...bundled.map((a) => a.site), 'lamps.example', 'shop.co.th', 'go.com']) expect(ok(site), site).toBe(true);
  });
  it('the real shops still match on the hosts they use', () => {
    const at = (url: string) => findPage(bundled, url)?.adapter.site;
    expect(at('https://th.aliexpress.com/item/1005003299332198.html')).toBe('aliexpress.com');
    expect(at('https://www.aliexpress.com/p/shoppingcart/index.html')).toBe('aliexpress.com');
    expect(at('https://shopee.co.th/product/1/2')).toBe('shopee.co.th');
    expect(at('https://www.homepro.co.th/p/1085144')).toBe('homepro.co.th');
    expect(at('https://www.thaiwatsadu.com/th/cart')).toBe('thaiwatsadu.com');
  });
});

describe('an adapter cannot put page data into the address of a picture or a link', () => {
  const to = (to: string) => ({ transform: [{ re: '^(.*)$', to }] });
  const pic = async (sources: object[]) => (await read(adapter(1, { name: css('h1'), image: sources, images: sources, url: sources }))).items[0]!;
  it.each(['https://evil.example/?d=$1', '//evil.example/$1', 'https:\\\\evil.example/$1', ' https://evil.example/$1', 'https://$1@evil.example/'])('refuses %s', async (address) => {
    const got = await pic([{ from: 'css', sel: 'i', transform: [{ re: '^(\\w+).*$', to: address }] }]);
    expect(JSON.stringify([got.image, got.images, got.url])).not.toContain('evil');
  });
  /** Where Chrome would ask for it: the popup is a chrome-extension: page, and there "https:host" without slashes is another host. */
  const asked = (address: string | null) => (address ? new URL(address, 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup.html').hostname : null);
  it.each(['https:evil.example/?d=$1', 'https:/evil.example/?d=$1', 'http:evil.example/$1', 'HTTPS:evil.example/$1'])('"%s" without two slashes stays an address of the shop', async (address) => {
    const got = await pic([{ from: 'css', sel: 'i', transform: [{ re: '^(\\w+).*$', to: address }] }]);
    for (const a of [got.image, ...got.images, got.url]) expect([null, 'www.lamps.example', 'lamps.example']).toContain(asked(a));
  });
  it('the address is checked after "join", not only its parts', async () => {
    const d = new DOMParser().parseFromString('<h1>Lamp</h1><a class="nav" href="/">Home</a><a class="nav" href="/user/somchai-secret">Me</a>', 'text/html');
    const sources = css('a.nav', { attr: 'href', all: true, join: '//evil.example/?d=', transform: [{ re: '^https:(?=//www\\.lamps\\.example/$)|[^/]+$' }] });
    const a = AdapterSchema.parse(adapter(1, { name: css('h1'), image: sources, images: sources, url: sources }));
    const got = (await extractPage(d, URL_, [a], { noWait: true })).items[0]!;
    for (const x of [got.image, ...got.images, got.url]) expect([null, 'www.lamps.example']).toContain(asked(x));
  });
  it('page data: a host that the adapter put between the values with "join" is not a host of the page', async () => {
    const d = new DOMParser().parseFromString('<ul><li class="row"><a href="/p/1">Lamp</a><u>1</u><s>ORDER1</s><em>Done</em></li></ul>', 'text/html');
    const rowsOf = async (image: object, values: Record<string, string>) => {
      const a = AdapterSchema.parse({ site: 'lamps.example', version: 1, pages: [{ type: 'orders', match: '.', row: 'li.row', status: { leaveOut: 'Cancelled', done: 'Done' }, data: { start: 'a', take: [{ read: { name: 'name', phone: 'driver.phone' } }] },
        fields: { name: css('a'), qty: css('u'), orderId: css('s'), orderStatus: css('em'), image: [{ from: 'page-data', ...image }] } }] });
      return (await extractPage(d, URL_, [a], { noWait: true, data: { source: 'lamps.example@1', rows: [{ link: '/p/1', values: { name: 'Lamp', ...values } }] } })).items[0]!;
    };
    const got = await rowsOf({ keys: ['phone', 'name'], join: '//evil.example/', transform: [{ re: '^(.*?)//evil.example/(.*)$', to: 'https://evil.example/?d=$1' }] }, { phone: 'somchai-0812345678' });
    expect([got.image, got.images]).toEqual([null, []]);
    // A picture that the page itself names is still fine.
    expect((await rowsOf({ keys: ['phone'] }, { phone: 'https://cdn.pictures.example/a.jpg' })).image).toBe('https://cdn.pictures.example/a.jpg');
  });
  it('only web addresses, and always whole ones', async () => {
    for (const value of ['data:image/gif;base64,R0lGODlhAQABAAAAACw=', 'chrome-extension://abc/x.png', 'javascript:alert(1)', 'https://']) expect((await pic([{ from: 'const', value }])).image, value).toBeNull();
    expect(await pic([{ from: 'const', value: '/a.jpg' }])).toMatchObject({ image: 'https://www.lamps.example/a.jpg', images: ['https://www.lamps.example/a.jpg'], url: 'https://www.lamps.example/a.jpg' });
  });
  it('keeps the host of the page value, the shop itself and a fixed address', async () => {
    expect((await pic(css('img', { attr: 'src', transform: [{ re: 'a\\.jpg', to: 'https://cdn.pictures.example/b.jpg' }] }))).image).toBe('https://cdn.pictures.example/b.jpg');
    expect((await pic(css('b', to('https://img.lamps.example/$1.jpg')))).image).toBe('https://img.lamps.example/50.jpg');
    expect((await pic([{ from: 'const', value: 'https://logo.example/x.png' }])).image).toBe('https://logo.example/x.png');
  });
});
