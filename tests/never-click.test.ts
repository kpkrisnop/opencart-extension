import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import extractor from '../src/entrypoints/extractor';
import { pageMark } from '../src/entrypoints/popup/follow';
import { bundled } from '../src/lib/adapters';
import type { ExtractResult } from '../src/lib/extract';
import { pageStart } from '../src/lib/open-tabs';
import { readPageData } from '../src/lib/page-data';
import { cardData, showCard } from '../src/ui/shop-card';
import { line } from './sync-client';

// OpenCart never clicks buy, checkout or pay. So nothing that it runs in a shop's page may click anything or send a form, also not a moment later.

const did: string[] = [];
const note = (what: string) => function (this: Element) { did.push(what + ' ' + this.textContent!.trim().slice(0, 40)); };
const heard = (e: Event) => { did.push(e.type + ' event'); };
const EVENTS = ['click', 'submit', 'pointerdown', 'mousedown', 'touchstart', 'keydown'];

beforeEach(() => {
  vi.useFakeTimers();
  did.length = 0;
  (CSSStyleSheet.prototype as any).replaceSync ??= () => {}; // jsdom has none
  performance.getEntriesByType ??= () => [];
  EVENTS.forEach((e) => window.addEventListener(e, heard, true));
  // An element outside the page or in a shadow root is not heard, and submit() makes no event at all.
  vi.spyOn(HTMLElement.prototype, 'click').mockImplementation(note('click()'));
  vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(note('submit()'));
  vi.spyOn(HTMLFormElement.prototype, 'requestSubmit').mockImplementation(note('requestSubmit()'));
});
afterEach(() => {
  EVENTS.forEach((e) => window.removeEventListener(e, heard, true));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Everything that OpenCart runs in a shop's page, on this page. */
async function runAll(html: string, url: string) {
  document.documentElement.innerHTML = html;
  vi.stubGlobal('location', new URL(url));
  pageStart();
  extractor.main();
  const { extract, snapshot } = (globalThis as any).__opencart;
  const later = async <T>(p: Promise<T>) => { await vi.advanceTimersByTimeAsync(10_000); return p; };
  const r = await later<ExtractResult>(extract(bundled, bundled));
  if (r.ask) await later(extract(bundled, bundled, { source: r.source, rows: readPageData(r.ask) }));
  snapshot();
  pageMark();
  showCard(cardData(line('1')));
  expect(document.getElementById('opencart-overlay')).not.toBeNull();
  await vi.advanceTimersByTimeAsync(10_000);
  return r;
}

const SHOP = `<title>Lamp</title><h1>Lamp</h1><form action="/cart"><label for="s">Size</label><select id="s"><option>S</option><option selected>XL</option></select>
  <input type="number" name="quantity" value="1"><button>ซื้อสินค้า Buy now</button><button type="button">Add to cart</button></form>
  <a href="#checkout">Checkout</a><form action="/pay"><input type="submit" value="Pay"></form><div role="button">สั่งซื้อสินค้า</div>`;

it('nothing that runs in a shop page clicks or sends a form', async () => {
  const r = await runAll(SHOP, 'https://shop.example/p/1');
  expect(r.items[0]).toMatchObject({ name: 'Lamp', qty: 1 }); // it was read
  expect(did).toEqual([]);
});

// Not in the public repo, which has no saved pages.
describe.skipIf(!existsSync('fixtures'))('nor in a saved page of a real shop', () => {
  const pages = existsSync('fixtures') ? readdirSync('fixtures', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.html')) : [];
  it.each(pages)('%s', async (f) => {
    const file = 'fixtures/' + f.replace(/\.html$/, '');
    const r = await runAll(readFileSync(file + '.html', 'utf8'), JSON.parse(readFileSync(file + '.meta.json', 'utf8')).url);
    expect(r.source).not.toBe('generic'); // the adapter of the shop read it
    expect(r.items.length).toBeGreaterThan(0);
    expect(did).toEqual([]);
  });
});

it('the watch hears each way to click or send', () => {
  document.body.innerHTML = '<form><button type="button">Buy</button></form>';
  const form = document.querySelector('form')!, button = document.querySelector('button')!;
  button.click(); button.dispatchEvent(new MouseEvent('click')); form.submit(); form.requestSubmit();
  expect(did).toEqual(['click() Buy', 'click event', 'submit() Buy', 'requestSubmit() Buy']);
});

it('no other code is put into a shop page: add it to runAll first', () => {
  const src = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => readFileSync('src/' + f, 'utf8')).join('\n');
  const all = (re: RegExp) => [...src.matchAll(re)].map((m) => m[1]!).sort();
  expect(all(/executeScript\(.*?(?:func|files): ([^,}]+?) *[,}]/g)).toEqual(["['/extractor.js']", 'func as any', 'pageStart', 'readPageData', 'showCard']);
  expect(src.match(/executeScript\(/g)).toHaveLength(5);
  expect(all(/\binPage\(tabId, ([^,)]+)/g)).toEqual(['fn', 'pageMark', 'pageMark']);
  expect(src.match(/\brun\(tabId, /g)).toHaveLength(2); // extract and snapshot
  expect(all(/__opencart\.(\w+)/g)).toEqual(['extract', 'snapshot']);
  expect(src).not.toMatch(/defineContentScript|registerContentScripts/);
});
