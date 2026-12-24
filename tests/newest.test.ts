import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { getShops } from '../src/lib/adapters';
import { ASK_URL, checkNewest, checkNewestIfDue, getNewest, GUIDE_URL, isNewer, LATER_KEY, newerThanThis, NEWEST_KEY, RELEASE_URL } from '../src/lib/newest';
import { SHOPS_URL, updateShops, watchShops } from '../src/lib/shops';
import { mountNewest, mountNewestCheck, mountNewestLine } from '../src/ui/newest';

// Is a newer OpenCart out? GitHub is simulated here.
const FIRST = 1_800_000_000_000, HOUR = 60 * 60_000, DAY = 24 * HOUR;
/** What GitHub says: an Error is thrown, a Response is given as it is, a text too, anything else as JSON. */
let release: unknown, shops: unknown;
const asked = vi.fn();
const out = (tag_name: unknown, more: object = {}) => ({ tag_name, draft: false, prerelease: false, html_url: 'https://evil.example/', body: '<b>Notes</b>', ...more });
const at = (ms: number) => vi.spyOn(Date, 'now').mockReturnValue(ms);
const have = (version: string) => vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version } as any);
const newer = async () => newerThanThis(await getNewest());
const known = (version: string) => fakeBrowser.storage.local.set({ [NEWEST_KEY]: { version, at: FIRST, full: FIRST } });
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid=${id}]`);

beforeEach(() => {
  fakeBrowser.reset();
  vi.restoreAllMocks();
  asked.mockReset();
  have('1.8.2');
  release = out('v1.9.0');
  shops = { adapters: [] };
  document.body.innerHTML = '<header id="where"></header><div id="root"></div><button id="b"></button><p id="s"></p>';
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    asked(url, init);
    const body = url === ASK_URL ? release : url === SHOPS_URL + 'index.json' ? shops : undefined;
    if (body instanceof Error) throw body;
    return body instanceof Response ? body : body === undefined ? new Response('', { status: 404 }) : new Response(typeof body === 'string' ? body : JSON.stringify(body));
  });
});

it.each([['1.10.0', '1.9.0', true], ['1.9.0', '1.10.0', false], ['2.0.0', '1.99.99', true], ['1.8.10', '1.8.9', true], ['1.8.2', '1.8.2', false], ['1.8.1', '1.8.2', false], ['1.7.9', '1.8.2', false]])('%s is newer than %s: %s', (a, b, yes) => {
  expect(isNewer(a, b)).toBe(yes);
});

describe('asking GitHub', () => {
  it('one request, without a cookie, a referrer or anything about the user', async () => {
    await Promise.all([checkNewest(), checkNewest()]); // two presses at once are one check
    expect(asked.mock.calls.map(([url]) => url)).toEqual(['https://api.github.com/repos/kpkrisnop/opencart-extension/releases/latest']);
    const init = asked.mock.calls[0]![1];
    expect(init).toEqual({ credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error', signal: expect.any(AbortSignal) });
    expect(await newer()).toBe('1.9.0');
  });
  it('only the version of the answer is stored', async () => {
    at(FIRST);
    await checkNewest();
    expect(await fakeBrowser.storage.local.get()).toEqual({ [NEWEST_KEY]: { version: '1.9.0', full: FIRST, at: FIRST } });
  });
  it.each(['v1.8.2', '1.8.2', 'v1.8.1', 'v0.9.0'])('%s is not newer', async (tag) => {
    release = out(tag);
    await checkNewest();
    expect([await newer(), (await getNewest()).failed]).toEqual(['', undefined]);
  });

  const bad: [string, () => unknown][] = [
    ['a draft', () => out('v2.0.0', { draft: true })], ['a test version', () => out('v2.0.0', { prerelease: true })], ['no word about a draft', () => ({ tag_name: 'v2.0.0' })],
    ...['v2.0.0-beta', '2.0', 'v2.0.0.1', 'latest', '', ' v2.0.0', 'v2.0.0\n', 'v2.-1.0', 'v02.0.0', 'v2.0.999999', '<img src=x>', 2, null].map((t): [string, () => unknown] => [`the version ${JSON.stringify(t)}`, () => out(t)]),
    ['a list', () => []], ['null', () => null], ['a web page', () => '<html>'], ['half an answer', () => '{"tag_name": "v2.0.0", "dra'], ['a huge answer', () => out('v2.0.0', { body: 'x'.repeat(200_000) })]];
  it.each(bad)('%s: no message, what was known stays, and the next try is a day later', async (_, body) => {
    release = body();
    at(FIRST); await checkNewestIfDue();
    expect([await newer(), (await getNewest()).failed]).toEqual(['', 'The answer from GitHub could not be read.']);
    at(FIRST + HOUR); await checkNewestIfDue();
    expect(asked).toHaveBeenCalledTimes(1);
    release = out('v1.9.0');
    at(FIRST + DAY); await checkNewestIfDue();
    expect([await newer(), (await getNewest()).failed]).toEqual(['1.9.0', undefined]);
    release = body();
    await checkNewest();
    expect(await newer()).toBe('1.9.0');
  });
  it.each([['rate limited, 403', () => new Response('{}', { status: 403 }), 'gives no answer'], ['429', () => new Response('{}', { status: 429 }), 'gives no answer'], ['500', () => new Response('', { status: 500 }), 'gives no answer'],
    ['no release', () => new Response('{}', { status: 404 }), 'gives no answer'], ['offline', () => new TypeError('Failed to fetch'), 'Check the internet connection']])('%s: no message, and the next alarm tries again', async (_, body, text) => {
    release = body();
    at(FIRST); await checkNewestIfDue();
    expect(await newer()).toBe('');
    expect((await getNewest()).failed).toContain(text);
    release = out('v1.9.0');
    at(FIRST + HOUR); await checkNewestIfDue();
    expect([await newer(), (await getNewest()).failed]).toEqual(['1.9.0', undefined]);
  });
});

describe('once a day', () => {
  it('a new install asks at the first alarm, then a day later, and after the clock was set back', async () => {
    expect(await newer()).toBe('');
    for (const [ms, times] of [[FIRST, 1], [FIRST + DAY - 1, 1], [FIRST + DAY, 2], [FIRST, 3], [FIRST + HOUR, 3]] as const) {
      at(ms); await checkNewestIfDue();
      expect(asked).toHaveBeenCalledTimes(times);
    }
  });
  it('without a connection it waits for the next alarm', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await checkNewestIfDue();
    expect(asked).not.toHaveBeenCalled();
    expect(await getNewest()).toEqual({});
  });
  const ring = async () => { watchShops(); await fakeBrowser.alarms.onAlarm.trigger({ name: 'shops', scheduledTime: 0, persistAcrossSessions: true }); };
  it('one alarm for both checks. The one for versions fails or hangs: shops are updated', async () => {
    for (const body of [new TypeError('Failed to fetch'), '<html>']) {
      await fakeBrowser.storage.local.clear();
      release = body;
      await ring();
      await vi.waitFor(async () => { expect((await getShops()).result).toBe('Everything is up to date.'); expect((await getNewest()).failed).toBeTruthy(); });
    }
    const before = await getShops();
    await checkNewest();
    expect(await getShops()).toEqual(before);
  });
  it('the one for shops fails: the version is known, and the next check of shops leaves it', async () => {
    shops = new TypeError('Failed to fetch');
    await ring();
    await vi.waitFor(async () => { expect(await newer()).toBe('1.9.0'); expect((await getShops()).result).toContain('Could not reach the shop updates.'); });
    const before = await getNewest();
    await updateShops();
    expect(await getNewest()).toEqual(before);
  });
});

describe('telling people', () => {
  const root = () => document.getElementById('root')!;
  it('a note above the list, with our own addresses only', async () => {
    await checkNewest();
    await mountNewest(root());
    expect(q('newer')!.textContent).toBe('OpenCart 1.9.0 is out. You have 1.8.2.Get itHow to updateLater');
    expect(root().previousElementSibling).toBe(q('newer'));
    expect([...q('newer')!.querySelectorAll('a')].map((a) => a.href)).toEqual([RELEASE_URL, GUIDE_URL]);
    expect(RELEASE_URL).toBe('https://github.com/kpkrisnop/opencart-extension/releases/latest');
  });
  it('Later hides the note and the line in the popup, in every window, until a still newer version', async () => {
    await known('1.9.0');
    await mountNewest(root());
    await mountNewestLine(document.getElementById('where')!); // another window: it follows the storage as well
    expect(q('newer-line')!.textContent).toBe('OpenCart 1.9.0 is out');
    q('newer-later')!.click();
    await vi.waitFor(() => expect([q('newer'), q('newer-line')]).toEqual([null, null]));
    expect(await fakeBrowser.storage.local.get(LATER_KEY)).toEqual({ [LATER_KEY]: '1.9.0' });
    await checkNewest(); // the same version again
    expect(q('newer')).toBeNull();
    release = out('v1.10.0');
    await checkNewest();
    await vi.waitFor(() => expect([q('newer')?.textContent, q('newer-line')?.textContent]).toEqual([expect.stringContaining('OpenCart 1.10.0 is out.'), 'OpenCart 1.10.0 is out']));
  });
  it('after the update the note is gone at once, without a check', async () => {
    await known('1.9.0');
    have('1.9.0');
    await mountNewest(root());
    expect([q('newer'), asked.mock.calls.length]).toEqual([null, 0]);
  });
  it('a failed check changes nothing in the note, and a release that was taken back removes it', async () => {
    await known('1.9.0');
    await mountNewest(root());
    const note = q('newer');
    release = new TypeError('Failed to fetch');
    await checkNewest();
    await new Promise((r) => setTimeout(r, 20));
    expect(q('newer')).toBe(note);
    release = out('v1.8.2');
    await checkNewest();
    await vi.waitFor(() => expect(q('newer')).toBeNull());
  });
  it('Settings says what the last check found, also after Later', async () => {
    const button = document.getElementById('b') as HTMLButtonElement, says = document.getElementById('s')!;
    vi.spyOn(fakeBrowser.runtime, 'sendMessage').mockImplementation((async () => { await checkNewest(); return true; }) as any); // the worker
    mountNewestCheck(button, says);
    await vi.waitFor(() => expect(says.textContent).toBe('Not checked yet.'));
    const press = async (text: string) => {
      button.click();
      expect([button.disabled, says.textContent]).toEqual([true, 'Checking for a new version…']);
      await vi.waitFor(() => expect(button.disabled).toBe(false));
      await vi.waitFor(() => expect(says.textContent).toMatch(new RegExp('^' + text + ' Last check: \\d\\d:\\d\\d\\.$')));
    };
    release = out('v1.8.2');
    await press('You have the newest version\\.');
    release = out('v1.9.0');
    await fakeBrowser.storage.local.set({ [LATER_KEY]: '1.9.0' });
    await press('OpenCart 1\\.9\\.0 is out\\.');
    release = new TypeError('Failed to fetch');
    await press('OpenCart 1\\.9\\.0 is out\\. No answer from GitHub\\. Check the internet connection\\. OpenCart tries again by itself\\.');
  });
  it('the worker from before an update does not know the question: Settings says so', async () => {
    vi.spyOn(fakeBrowser.runtime, 'sendMessage').mockResolvedValue(undefined as any);
    mountNewestCheck(document.getElementById('b') as HTMLButtonElement, document.getElementById('s')!);
    document.getElementById('b')!.click();
    await vi.waitFor(() => expect(document.getElementById('s')!.textContent).toBe('Restart OpenCart first, then check again.'));
  });
});
