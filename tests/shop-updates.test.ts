import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { adapterIndex, listSites } from '../scripts/adapter-test-lib';
import type { Adapter } from '../src/lib/adapter-schema';
import { bundled, getShops, idPerVariantSites, loadAdapters, newest, SHOPS_KEY } from '../src/lib/adapters';
import { correctKeys, OpenCartDB, saveItems } from '../src/lib/db';
import { emptyExtracted } from '../src/lib/extracted';
import { importItems } from '../src/lib/import';
import { currentKey, productKey, toItem } from '../src/lib/merge';
import type { Item } from '../src/lib/schema';
import { ASK_URL } from '../src/lib/newest';
import { readIndex, SHOPS_URL, updateIfDue, updateShops, watchShops } from '../src/lib/shops';
import { shopRows } from '../src/ui/shops';

const HP = 'homepro.co.th', TWD = 'thaiwatsadu.com', FIRST = 1_800_000_000_000, HOUR = 60 * 60_000, DAY = 24 * HOUR;
const own = (site: string) => bundled.find((a) => a.site === site)!;
const next = (site: string, more: object = {}): any => ({ ...structuredClone(own(site)), version: own(site).version + 1, ...more });
const NEW = { site: 'new-shop.example', version: 1, pages: [{ type: 'item', match: '^https://new-shop\\.example/', fields: { name: [{ from: 'css', sel: 'h1' }] } }] };

/** The public repository: file name to content (text as it is, anything else as JSON, an Error is thrown). */
let files: Record<string, unknown>;
const asked = vi.fn();
const names = () => asked.mock.calls.map(([url]) => String(url).replace(SHOPS_URL, ''));
/** Publish these adapters, with an index that lists them. */
const publish = (list: Record<string, any>, extra: unknown[] = []) => {
  files = { ...list, 'index.json': { adapters: [...Object.entries(list).map(([file, a]) => ({ file, site: a.site, version: a.version })), ...extra] } };
};
const versions = async () => Object.fromEntries((await loadAdapters()).map((a) => [a.site, a.version]));

beforeEach(async () => {
  fakeBrowser.reset();
  await loadAdapters();
  files = {};
  asked.mockReset();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    asked(url, init);
    const body = files[url.replace(SHOPS_URL, '')];
    if (body instanceof Error) throw body;
    return body === undefined ? new Response('404', { status: 404 }) : new Response(typeof body === 'string' ? body : JSON.stringify(body));
  });
});

describe('adapters/index.json', () => {
  const index = JSON.parse(readFileSync('adapters/index.json', 'utf8'));
  it('is up to date (npm run gen:index)', () => expect(index).toEqual(adapterIndex('.')));
  it('is accepted by the extension, with one line per shop', () => {
    expect(readIndex(index)).toEqual({ entries: index.adapters, bad: 0 });
    expect(new Set(index.adapters.map((a: any) => a.site)).size).toBe(index.adapters.length);
  });
  it('is not taken for an adapter', () => {
    expect(listSites('.')).not.toContain('index');
    expect(bundled.map((a) => a.site).sort()).toEqual(index.adapters.map((a: any) => a.site).sort());
  });
});

describe('the adapters in use', () => {
  it('the highest version per shop; the bundled one wins a tie and after an update of OpenCart', () => {
    const same = next(HP, { version: own(HP).version, notes: 'downloaded' });
    expect(newest(bundled, [same]).find((a) => a.site === HP)).toBe(own(HP));
    expect(newest(bundled, [next(HP), NEW]).map((a) => [a.site, a.version])).toEqual([...bundled.map((a) => [a.site, a.version + (a.site === HP ? 1 : 0)]), [NEW.site, 1]]);
    expect(newest([next(HP, { version: 99 })], [next(HP)])[0]!.version).toBe(99);
  });
  it('a stored one that this program cannot read is skipped', () => {
    expect(newest(bundled, [next(HP, { option: 1 }), null, 'x'])).toEqual(bundled);
  });
});

describe('downloading', () => {
  it('gets the index, then only newer files, without anything about the user', async () => {
    publish({ 'homepro.json': next(HP), 'thaiwatsadu.json': own(TWD), 'aliexpress.json': { ...own('aliexpress.com'), version: 1 }, 'new-shop.json': NEW });
    await updateShops();
    expect(names()).toEqual(['index.json', 'homepro.json', 'new-shop.json']);
    for (const [, init] of asked.mock.calls) {
      expect(init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', signal: expect.any(AbortSignal) });
      expect(init).not.toHaveProperty('headers');
      expect(init).not.toHaveProperty('body');
    }
    expect(await versions()).toMatchObject({ [HP]: own(HP).version + 1, [NEW.site]: 1, [TWD]: own(TWD).version });
    expect(await getShops()).toMatchObject({ result: 'Updated: homepro.co.th, new-shop.example.', problems: {} });
    asked.mockClear();
    await updateShops();
    expect(names()).toEqual(['index.json']);
    expect((await getShops()).result).toBe('Everything is up to date.');
  });

  it.each([
    ['not JSON', '{"site"', 'broken'],
    ['a wrong value', next(HP, { pages: [] }), 'broken'],
    ['a bad regular expression', next(HP, { pages: [{ type: 'item', match: '(', fields: {} }] }), 'broken'],
    ['a bad regular expression in a transform', next(HP, { pages: [{ type: 'item', match: 'x', fields: { name: [{ from: 'css', sel: 'a', transform: [{ re: '(' }] }] } }] }), 'broken'],
    ['another shop inside', next(TWD, { version: own(HP).version + 1 }), 'broken'],
    ['a version that is too high', next(HP, { version: 1_000_001 }), 'broken'],
    ['too large', next(HP, { notes: 'x'.repeat(200_000) }), 'broken'],
    ['a new option', next(HP, { option: true }), 'newer'],
    ['a new kind of source', next(HP, { pages: [{ type: 'item', match: 'x', fields: { name: [{ from: 'xpath', sel: '//h1' }] } }] }), 'newer'],
    ['a new field', next(HP, { pages: [{ type: 'item', match: 'x', fields: { weight: [{ from: 'css', sel: 'a' }] } }] }), 'newer'],
    ['a new transform by name', next(HP, { pages: [{ type: 'item', match: 'x', fields: { name: [{ from: 'css', sel: 'a', transform: ['swap'] }] } }] }), 'newer'],
    ['a new transform step', next(HP, { pages: [{ type: 'item', match: 'x', fields: { name: [{ from: 'css', sel: 'a', transform: [{ split: ',' }] }] } }] }), 'newer'],
    ['a broken transform', next(HP, { pages: [{ type: 'item', match: 'x', fields: { name: [{ from: 'css', sel: 'a', transform: [{ re: 5 }] }] } }] }), 'broken'],
  ])('refuses a file with %s: the working one stays, the other shop is updated', async (_, body, why) => {
    publish({ 'homepro.json': next(HP), 'new-shop.json': NEW });
    files['homepro.json'] = body;
    await updateShops();
    expect(await versions()).toMatchObject({ [HP]: own(HP).version, [NEW.site]: 1 });
    expect(await getShops()).toMatchObject({ problems: { [HP]: { version: own(HP).version + 1, why } }, result: 'Updated: new-shop.example. 1 update could not be used.' });
  });

  it.each([['an older file, still kept by GitHub', () => own(HP), 'late', 'is not there yet'], ['a file newer than the index', () => next(HP, { version: 99 }), 'late', 'is not there yet'],
    ['a missing file', () => undefined, 'unreachable', 'could not be downloaded'], ['no connection halfway', () => new TypeError('Failed to fetch'), 'unreachable', 'could not be downloaded']])('%s: not called broken, and tried again', async (_, body, why, text) => {
    publish({ 'homepro.json': next(HP), 'new-shop.json': NEW });
    files['homepro.json'] = body();
    await updateShops();
    expect(await versions()).toMatchObject({ [HP]: own(HP).version, [NEW.site]: 1 });
    expect(await getShops()).toMatchObject({ problems: { [HP]: { version: own(HP).version + 1, why } }, result: 'Updated: new-shop.example. 1 update is not there yet. OpenCart tries again within an hour.' });
    expect(shopRows(bundled, await getShops()).find((r) => r.site === HP)!.problem).toBe(`Version ${own(HP).version + 1} ${text}. OpenCart tries again within an hour.`);
  });

  it('a version so high that nothing can follow it is refused, in the index too', async () => {
    const top = next(HP, { version: Number.MAX_SAFE_INTEGER });
    expect(newest(bundled, [top])).toEqual(bundled);
    publish({ 'homepro.json': top });
    await updateShops();
    expect(names()).toEqual(['index.json']);
    expect((await versions())[HP]).toBe(own(HP).version);
    publish({ 'homepro.json': next(HP) });
    await updateShops();
    expect((await versions())[HP]).toBe(own(HP).version + 1);
  });

  it('an adapter that is gone from the index stays; the old content with a higher version replaces it', async () => {
    publish({ 'homepro.json': next(HP, { notes: 'bad' }) });
    await updateShops();
    publish({});
    await updateShops();
    expect((await versions())[HP]).toBe(own(HP).version + 1);
    publish({ 'homepro.json': { ...own(HP), version: own(HP).version + 2 } });
    await updateShops();
    expect((await loadAdapters()).find((a) => a.site === HP)).toEqual({ ...own(HP), version: own(HP).version + 2 });
  });

  it('a downloaded version also survives a broken and an older one', async () => {
    publish({ 'homepro.json': next(HP) });
    await updateShops();
    publish({ 'homepro.json': next(HP, { version: 50, pages: 5 }) });
    await updateShops();
    expect((await versions())[HP]).toBe(own(HP).version + 1);
    publish({ 'homepro.json': own(HP) });
    await updateShops();
    expect((await versions())[HP]).toBe(own(HP).version + 1);
    expect((await getShops()).problems).toEqual({});
  });

  it('bad lines in the index are skipped: no other address can be asked for', async () => {
    const line = (file: unknown, site: unknown = 'x.example', version: unknown = 9) => ({ file, site, version });
    publish({ 'homepro.json': next(HP) }, ['../../evil.json', 'https://evil.example/a.json', 'a/b.json', 'a.json?x', 'A.json', 'index.json', 'schema.json', 'a.js', '', 7].map((f) => line(f))
      .concat(line('a.json', '__proto__'), line('a.json', 'x.example', '9'), line('a.json', 'x.example', 0), null as any));
    await updateShops();
    expect(names()).toEqual(['index.json', 'homepro.json']);
    expect((await getShops()).result).toBe('Updated: homepro.co.th. 14 updates could not be used.');
  });

  it.each([['offline', new TypeError('Failed to fetch'), 'Check the internet connection'], ['not an index', { hello: 1 }, 'could not be read'], ['a web page', '<html>', 'could not be read']])('%s: says so, and everything stays', async (_, body, text) => {
    publish({ 'homepro.json': next(HP) });
    await updateShops();
    files['index.json'] = body;
    await updateShops();
    expect((await getShops()).result).toContain(text);
    expect((await versions())[HP]).toBe(own(HP).version + 1);
  });

  it('two presses at once are one check', async () => {
    publish({});
    await Promise.all([updateShops(), updateShops()]);
    expect(names()).toEqual(['index.json']);
  });
});

describe('once a day', () => {
  const at = (ms: number) => vi.spyOn(Date, 'now').mockReturnValue(ms);
  it('checks when a day has passed, also after an index that cannot be read, and after the clock was set back', async () => {
    publish({});
    at(FIRST); await updateIfDue(); await updateIfDue();
    expect(asked).toHaveBeenCalledTimes(1);
    files = { 'index.json': '<html>' };
    at(FIRST + DAY - 1); await updateIfDue();
    expect(asked).toHaveBeenCalledTimes(1);
    at(FIRST + DAY); await updateIfDue(); await updateIfDue();
    expect(asked).toHaveBeenCalledTimes(2);
    at(FIRST); await updateIfDue();
    expect(asked).toHaveBeenCalledTimes(3);
  });
  it('the next alarm tries again what was not there yet, and only that', async () => {
    publish({ 'homepro.json': next(HP), 'thaiwatsadu.json': next(TWD, { pages: 5 }), 'new-shop.json': NEW });
    files['homepro.json'] = own(HP); // the old copy
    at(FIRST); await updateIfDue();
    asked.mockClear();
    at(FIRST + HOUR); await updateIfDue();
    expect(names()).toEqual(['index.json', 'homepro.json']);
    files['homepro.json'] = next(HP);
    at(FIRST + 2 * HOUR); await updateIfDue();
    expect((await versions())[HP]).toBe(own(HP).version + 1);
    expect(await getShops()).toMatchObject({ problems: { [TWD]: { why: 'broken' } } });
    asked.mockClear();
    at(FIRST + 3 * HOUR); await updateIfDue();
    expect(asked).not.toHaveBeenCalled();
    at(FIRST + DAY); await updateIfDue(); // the day counts from the full check, and then the refused file is tried too
    expect(names()).toEqual(['index.json', 'thaiwatsadu.json']);
  });
  it('when the index was not reached, the next alarm tries again', async () => {
    files = { 'index.json': new TypeError('Failed to fetch') };
    at(FIRST); await updateIfDue();
    publish({ 'homepro.json': next(HP) });
    at(FIRST + HOUR); await updateIfDue(); await updateIfDue();
    expect(names()).toEqual(['index.json', 'index.json', 'homepro.json']);
  });
  it('without a connection it waits for the next alarm', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await updateIfDue();
    expect(asked).not.toHaveBeenCalled();
    expect((await getShops()).at).toBeUndefined();
  });
  it('the worker keeps one alarm, and the alarm starts both checks', async () => {
    publish({});
    watchShops();
    await vi.waitFor(async () => expect(await fakeBrowser.alarms.get('shops')).toMatchObject({ periodInMinutes: 60 }));
    await fakeBrowser.alarms.onAlarm.trigger({ name: 'shops', scheduledTime: 0, persistAcrossSessions: true });
    await vi.waitFor(() => expect(names().sort()).toEqual([ASK_URL, 'index.json']));
  });
});

describe('product keys follow the adapters in use', () => {
  const size = [{ name: 'Size', value: 'M' }], SHOP = 'pipes.example', KEY = `${SHOP}:123456`;
  const line = (o: Partial<Item> = {}, productId = '123456', site = SHOP): Item =>
    ({ ...toItem({ ...emptyExtracted(), name: 'Pipe', productId, qty: 2, variants: size }, { site, capturedFrom: 'item', adapterVersion: null, notes: 'mine' }), ...o });
  const use = (...downloaded: unknown[]) => fakeBrowser.storage.local.set({ [SHOPS_KEY]: { downloaded, problems: {} } });
  /** An invented shop: whether a real one has the option is its own business. */
  const flagged = () => ({ ...NEW, site: SHOP, idPerVariant: true });
  let n = 0;
  /** A database with these lines, closed: opening it again is a new page. */
  const stored = async (...items: Item[]) => { const d = new OpenCartDB('shops-' + n++); await d.items.bulkPut(items); d.close(); return d.name; };

  it('the set of shops changes with the downloaded adapters, both ways', async () => {
    const hashed = productKey(SHOP, '123456', size);
    expect(hashed).not.toBe(KEY);
    await use(flagged()); await loadAdapters();
    expect(productKey(SHOP, '123456', size)).toBe(KEY);
    await use({ ...flagged(), version: 2, idPerVariant: undefined }); await loadAdapters();
    expect(idPerVariantSites).not.toContain(SHOP);
    expect(productKey(SHOP, '123456', size)).toBe(hashed);
  });

  it('opening the list corrects the keys and nothing else, and back again when the option goes away', async () => {
    const hashed = line(), v1 = line({ id: hashed.productKey }), other = line({ productKey: 'kept' }, '1', 'other.example'), made = line({}, 'u1flzlk3');
    const plain = line({ variants: [], productKey: KEY });
    const all = [hashed, v1, other, made, plain];
    const name = await stored(...all);
    const read = async () => { const d = new OpenCartDB(name); const rows = await d.items.bulkGet(all.map((i) => i.id)); d.close(); return rows; };
    await use(flagged());
    expect(await read()).toEqual([{ ...hashed, productKey: KEY }, { ...v1, productKey: KEY }, other, made, plain]);
    await use();
    expect(await read()).toEqual(all);
  });

  it('two sizes that now share a key stay two lines, and get their own keys back', async () => {
    const m = line(), l = line({}, '123456'); l.variants = [{ name: 'Size', value: 'L' }]; l.productKey = productKey(SHOP, '123456', l.variants);
    const name = await stored(m, l);
    await use(flagged());
    const d = new OpenCartDB(name);
    expect((await d.items.toArray()).map((i) => [i.productKey, i.qty])).toEqual([[KEY, 2], [KEY, 2]]);
    await use(); await loadAdapters(); await correctKeys(d);
    expect((await d.items.bulkGet([m.id, l.id])).map((i) => i!.productKey)).toEqual([m.productKey, l.productKey]);
  });

  it('a second opening writes nothing', async () => {
    const name = await stored(line());
    await use(flagged());
    const first = new OpenCartDB(name); await first.open(); first.close();
    const second = new OpenCartDB(name);
    let writes = 0;
    second.items.hook('updating', () => { writes++; });
    expect((await second.items.toArray())[0]!.productKey).toBe(KEY);
    expect(writes).toBe(0);
  });

  it('the list opens when extension storage fails or a line is odd, and no key is touched', async () => {
    const it0 = line();
    const name = await stored(it0);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(fakeBrowser.storage.local, 'get').mockRejectedValue(new Error('storage is broken'));
    expect(await new OpenCartDB(name).items.toArray()).toEqual([it0]);
    vi.restoreAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const odd = await stored({ id: 'odd', variants: 7, site: SHOP, productId: '123456', productKey: KEY } as any, it0);
    expect(await new OpenCartDB(odd).items.count()).toBe(2);
  });

  it('opening asks nothing from the network', async () => {
    await new OpenCartDB(await stored(line())).items.count();
    expect(asked).not.toHaveBeenCalled();
  });

  it('a save after the change finds the line, and an import gets the new key', async () => {
    const it0 = line();
    const name = await stored(it0);
    await use(flagged());
    const d = new OpenCartDB(name);
    await d.open();
    expect((await saveItems([line({ variants: [] })], {}, d)).duplicates).toMatchObject([{ productKey: KEY, existing: { id: it0.id } }]);
    await use(); // the set follows at the import itself
    const again = line({ productKey: KEY });
    await importItems(JSON.stringify([again]), d);
    expect((await d.items.get(again.id))!.productKey).toBe(currentKey({ ...again, productKey: KEY }));
    expect((await d.items.get(again.id))!.productKey).not.toBe(KEY);
  });
});

describe('the Shops table', () => {
  const st = (o: object) => ({ downloaded: [], problems: {}, ...o });
  const page = (type: string, verified?: boolean) => ({ type, match: 'x', row: 'li', fields: {}, ...(verified !== undefined && { verified }) });
  const shop = (version: number, ...pages: object[]) => ({ site: 'a.example', version, pages }) as Adapter;
  it('says yes, no or not checked', () => {
    expect(shopRows([shop(3, page('item'), page('cart', false))], st({}))).toEqual([{ site: 'a.example', item: 'yes', cart: 'not checked', version: '3', problem: '' }]);
    expect(shopRows([shop(3, page('item', false), page('item'))], st({}))[0]).toMatchObject({ item: 'yes', cart: 'no' });
  });
  it('says what is wrong, until a version that new is in use', () => {
    const text = (version: number, why: string, use = 3) => shopRows([shop(use, page('item'))], st({ problems: { 'a.example': { version, why } } }))[0]!.problem;
    expect(text(4, 'newer')).toBe('Update OpenCart to use the newest version');
    expect(text(4, 'broken')).toBe('Version 4 does not work. Version 3 stays in use.');
    expect(text(4, 'unreachable')).toContain('could not be downloaded');
    expect(text(4, 'newer', 4)).toBe('');
    expect(shopRows([], st({ problems: { 'b.example': { version: 1, why: 'newer' } } }))).toEqual([{ site: 'b.example', item: 'no', cart: 'no', version: 'none', problem: 'Update OpenCart to use the newest version' }]);
  });
});
