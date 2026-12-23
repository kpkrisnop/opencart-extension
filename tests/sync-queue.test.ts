import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PROPERTIES } from '../src/sinks/rows';
import { NotionSim } from './notion-sim';
import { computer, go, line, type Computer } from './sync-client';

// Regression tests for the notion review (docs/reviews/notion.md): nothing that was changed here may be forgotten.
describe('sync queue', () => {
  let api: NotionSim, a: Computer, ds: string;
  const sent = () => api.calls.filter((c) => c.path === '/pages').map((c) => c.body.properties['Item ID'].rich_text[0].text.content);
  const qty = (id: string) => api.of(id)[0]!.properties.Qty.number;
  beforeEach(async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    api = new NotionSim();
    ds = api.addSource({ Name: { title: {} }, ...PROPERTIES }).id;
    vi.stubGlobal('fetch', api.fetch);
    a = await computer();
    await a.connect(ds);
    return () => { vi.useRealTimers(); vi.unstubAllGlobals(); };
  });

  it('keeps failed items when the token is removed, and sends them after reconnecting', async () => {
    api.failures.push({ method: 'POST', path: /^\/pages$/, status: 400 });
    await go((await a.save(line('a')))());
    await a.m.clearConfig();
    await go((await a.save(line('b')))());
    expect(a.stored.get('pendingSync')).toEqual(['a', 'b']);
    await a.connect(ds);
    await go(a.m.requestSync());
    expect(sent()).toEqual(['a', 'a', 'b']);
    expect(a.stored.get('pendingSync')).toEqual([]);
  });
  it('a sync cut off by Chrome continues where it stopped, and saves made meanwhile are not forgotten', async () => {
    let later: Promise<unknown> | undefined;
    const cut = new Promise<void>((stopped) => {
      api.before = async (_m, path, body) => {
        if (path !== '/pages' || body.properties['Item ID'].rich_text[0].text.content !== 'c') return;
        later = (await a.save(line('d')))();
        void later;
        stopped();
        await new Promise(() => {});
      };
    });
    void (await a.save(line('a'), line('b'), line('c')))();
    await go(cut);
    await vi.advanceTimersByTimeAsync(100);
    api.before = undefined;
    await a.restart();
    expect(await a.waiting()).toEqual(['c', 'd']);
    await go(a.m.requestSync());
    expect(sent()).toEqual(['a', 'b', 'c', 'd']); // the row of c can still appear
    vi.setSystemTime(Date.now() + 5 * 60_000);
    await go(a.m.requestSync());
    expect(sent()).toEqual(['a', 'b', 'c', 'd', 'c']);
    expect(api.rows()).toHaveLength(4);
    expect(await a.waiting()).toEqual([]);
  });
  it('an edit made while its item is being sent stays queued until it is sent', async () => {
    let done = false;
    api.before = async (_m, path) => { if (path === '/pages' && !done) { done = true; await a.edit('a', { qty: 7 }); await a.edit('b', { qty: 8 }); } };
    await go((await a.save(line('a'), line('b')))());
    expect([qty('a'), qty('b')]).toEqual([1, 8]);
    expect(await a.waiting()).toEqual(['a']);
    await go(a.m.requestSync());
    expect(qty('a')).toBe(7);
    expect(await a.waiting()).toEqual([]);
  });
  it.each([[0, 'offline'], [401, 'bad token'], [429, 'rate limit']])('stops at once on %i (%s) and keeps every item', async (status) => {
    let n = 0;
    api.before = (_m, path) => { if (path === '/pages') { n++; if (!status) throw new TypeError('Failed to fetch'); } };
    if (status) api.failures.push({ method: 'POST', path: /^\/pages$/, status, times: 99 });
    await go((await a.save(line('a'), line('b'), line('c')))());
    expect(new Set(sent())).toEqual(new Set(['a']));
    expect(n).toBeLessThanOrEqual(5);
    expect(await a.waiting()).toEqual(['a', 'b', 'c']);
    expect(a.stored.get('pendingSync')).toEqual(['a', 'b', 'c']);
    expect((await a.state()).error).toBeTruthy();
  });
  it('one bad item does not block the others; deleted items leave the queue', async () => {
    api.failures.push({ method: 'POST', path: /^\/pages$/, status: 400 });
    await a.save(line('a'), line('b'));
    const r = await go(a.m.requestSync({ ids: ['a', 'gone', 'b'] }));
    expect(r).toMatchObject({ synced: 1, waiting: 1 });
    expect((await a.state()).failed).toMatchObject([{ id: 'a', name: 'Item a' }]);
    expect(a.stored.get('pendingSync')).toEqual(['a']);
  });
});
