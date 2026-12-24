import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListId } from '../src/lib/lists';
import { PROPERTIES } from '../src/sinks/rows';
import { NotionSim } from './notion-sim';
import { computer, go, line, type Computer } from './sync-client';

// Notion keys with names: how the connections of 1.6.1 and 1.7.0 get them, and that a key and the lists that use it always change together.
const K1 = 'test_key_one', K2 = 'test_key_two', K3 = 'test_key_three', B = 'b1b1b1b1' as ListId, C = 'c1c1c1c1' as ListId;
const LISTS = [{ id: 'main', name: 'Company', color: 'blue' }, { id: B, name: 'Private', color: 'purple' }, { id: C, name: 'Workshop', color: 'green' }];
let notion: NotionSim, a: string, b: string, c: string;
beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 23, 3, 0, 10), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.stubGlobal('navigator', {});
  notion = new NotionSim();
  vi.stubGlobal('fetch', notion.fetch);
  [a, b, c] = ['Office', 'Home', 'Spare'].map((t) => notion.addSource({ Name: { title: {} }, ...PROPERTIES }, t).id) as [string, string, string];
  notion.keys.set(K1, new Set([a, b, c])).set(K2, new Set([b])).set(K3, new Set([a]));
  return () => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); };
});
const at = (token: string, ds: string, databaseName: string) => ({ token, dataSourceId: ds, databaseName });
/** 1.7.0 with three lists: the first two share one key. */
const old = () => ({ lists: LISTS, notion: at(K1, a, 'Office'), ['notion:' + B]: at(K1, b, 'Home'), ['notion:' + C]: { token: K2 } });
const keys = (x: Computer) => (x.stored.get('notionKeys') ?? []) as { id: string; name: string; workspace: string; token: string; draft?: boolean }[];
const connections = (x: Computer) => ['notion', 'notion:' + B, 'notion:' + C].map((k) => x.stored.get(k));

describe('connections from before keys had names', () => {
  it('get one key for each token, named after the first list that uses it, and stay as they are', async () => {
    const x = await computer(old()), before = connections(x);
    await x.m.settleKeys();
    expect(keys(x)).toMatchObject([{ name: 'Company', workspace: '', token: K1 }, { name: 'Workshop', workspace: '', token: K2 }]);
    expect(connections(x)).toEqual(before);
    expect(notion.calls).toEqual([]);
    const ids = keys(x).map((k) => k.id);
    expect(await x.m.overview()).toEqual({
      keys: [{ id: ids[0], name: 'Company', workspace: '' }, { id: ids[1], name: 'Workshop', workspace: '' }],
      lists: [{ list: LISTS[0], key: ids[0], ds: a, database: 'Office' }, { list: LISTS[1], key: ids[0], ds: b, database: 'Home' }, { list: LISTS[2], key: ids[1] }],
    });
  });
  it('1.6.1: one list, no names of lists', async () => {
    const x = await computer({ notion: at(K1, a, 'Office') });
    await x.m.settleKeys();
    expect(keys(x)).toMatchObject([{ name: 'Office', token: K1 }]);
  });
  it('many at once, again and again, and after a restart add nothing', async () => {
    const x = await computer(old());
    await Promise.all([x.m.settleKeys(), x.m.overview(), x.m.settleKeys(), x.m.overview()]);
    const first = keys(x);
    expect(first).toHaveLength(2);
    await x.restart();
    await Promise.all([x.m.settleKeys(), x.m.overview()]);
    expect(keys(x)).toEqual(first);
  });
  it('interrupted at any write: the next start ends with the same keys and no connection is harmed', async () => {
    for (let n = 0; n < 2; n++) {
      const x = await computer(old()), before = connections(x), set = x.local.set;
      let left = n;
      x.local.set = async (o: object) => { if (left-- <= 0) return new Promise(() => {}); return set(o); };
      void x.m.settleKeys();
      await vi.advanceTimersByTimeAsync(100);
      x.local.set = set;
      vi.stubGlobal('navigator', {});
      await x.restart();
      await x.m.settleKeys();
      expect(keys(x).map((k) => [k.name, k.token])).toEqual([['Company', K1], ['Workshop', K2]]);
      expect(connections(x)).toEqual(before);
    }
  });
  it('a worker of the old version connects a list after the update: its key gets a name with the next look', async () => {
    const x = await computer(old());
    await x.m.settleKeys();
    x.stored.set('notion:' + C, at(K3, a, 'Office')); // written without knowing the names of keys
    expect((await x.m.overview()).lists[2]!.key).toBe(keys(x)[2]!.id);
    expect(keys(x).map((k) => [k.name, k.token])).toEqual([['Company', K1], ['Workshop', K2], ['Workshop 2', K3]]);
  });
  it('the workspace is asked once for each key; a key that is refused gets none', async () => {
    const x = await computer({ ...old(), ['notion:' + C]: { token: 'gone_key' } });
    await x.m.settleKeys();
    await go(x.m.learnWorkspaces());
    expect(keys(x).map((k) => k.workspace)).toEqual(['Test space', '']);
    notion.calls.length = 0;
    await go(x.m.learnWorkspaces());
    expect(notion.calls.map((c) => c.key)).toEqual(['gone_key']);
  });
  it('broken entries are left out and do not stop anything', async () => {
    const x = await computer({ ...old(), notionKeys: [null, 7, { id: 'x' }, { id: 'k', name: 'Mine', token: K1 }] });
    expect((await x.m.overview()).keys).toEqual([{ id: 'k', name: 'Mine', workspace: '' }, expect.objectContaining({ name: 'Workshop' })]);
  });
});

describe('adding and naming', () => {
  it('a new key, one that is here, one that is refused, and one that cannot be sent', async () => {
    const x = await computer(old());
    const about = { workspace: 'Test space', name: 'Shop key' };
    expect(await go(x.m.checkKey(K3))).toEqual(about);
    expect(await x.m.addKey(K3, '  Dad   and I ', about)).toMatchObject({ key: { name: 'Dad and I' }, there: false });
    expect(await x.m.addKey(K1, 'Other', about)).toMatchObject({ key: { name: 'Company', workspace: 'Test space' }, there: true });
    await expect(x.m.addKey('new', 'dad and i', { workspace: '', name: '' })).rejects.toThrow('There is already a key called "dad and i".');
    // Called as its connection in Notion; the workspace only when Notion gives no name.
    expect((await x.m.addKey('new', '', about)).key).toMatchObject({ name: 'Shop key', workspace: 'Test space' });
    expect((await x.m.addKey('new2', ' ', about)).key.name).toBe('Shop key 2');
    expect((await x.m.addKey('new3', '', { ...about, name: ' ' })).key.name).toBe('Test space');
    await expect(go(x.m.checkKey('wrong'))).rejects.toThrow('Notion does not accept this key.');
    notion.calls.length = 0;
    await expect(x.m.checkKey('กุญแจ')).rejects.toThrow('Notion does not accept this key.');
    await expect(x.m.checkKey('')).rejects.toThrow('Paste the key first.');
    expect(notion.calls).toEqual([]);
  });
  it('what Settings gets to show has no key in it', async () => {
    const x = await computer(old());
    expect(JSON.stringify([await x.m.overview(), await x.m.addKey(K3, '', { workspace: 'W', name: '' })])).not.toContain('test_key');
  });
  it('renaming keeps the id; an empty or taken name is refused', async () => {
    const x = await computer(old());
    await x.m.settleKeys();
    const [one] = keys(x);
    await x.m.renameKey(one!.id, 'Work');
    expect(keys(x)[0]).toEqual({ ...one, name: 'Work' });
    await x.m.renameKey(one!.id, 'work');
    await expect(x.m.renameKey(one!.id, ' ')).rejects.toThrow('Type a name for the key.');
    await expect(x.m.renameKey(one!.id, 'WORKSHOP')).rejects.toThrow('already a key called');
    await expect(x.m.renameKey('gone', 'x')).rejects.toThrow('no longer on this computer');
  });
});

describe('replacing', () => {
  const ready = async () => { const x = await computer(old()); await x.m.settleKeys(); return x; };
  it('is refused when the new key cannot open every database, and names those', async () => {
    const x = await ready(), id = keys(x)[0]!.id, before = structuredClone([...x.stored]);
    await expect(go(x.m.replaceKey(id, K3))).rejects.toThrow('The new key cannot open "Home", so nothing was changed.');
    notion.keys.set('none', new Set());
    await expect(go(x.m.replaceKey(id, 'none'))).rejects.toThrow('cannot open "Office" and "Home"');
    await expect(go(x.m.replaceKey(id, K2))).rejects.toThrow('already here, under the name "Workshop"');
    await expect(go(x.m.replaceKey(id, 'wrong'))).rejects.toThrow('does not accept this key');
    expect([...x.stored]).toEqual(before);
  });
  it('without an answer from Notion nothing is changed', async () => {
    const x = await ready(), before = structuredClone([...x.stored]);
    notion.keys.set('new', new Set([a, b]));
    notion.before = (_m, path) => { if (path.startsWith('/data_sources')) notion.offline = true; };
    await expect(go(x.m.replaceKey(keys(x)[0]!.id, 'new'))).rejects.toThrow('Nothing was changed. Notion cannot be reached.');
    expect([...x.stored]).toEqual(before);
  });
  it('changes the key and all its lists in one write, and no other list', async () => {
    const x = await ready(), id = keys(x)[0]!.id, set = x.local.set, writes: string[][] = [];
    notion.keys.set('new', new Set([a, b]));
    x.local.set = async (o: object) => { writes.push(Object.keys(o).sort()); return set(o); };
    expect((await go(x.m.replaceKey(id, 'new')))!.map((l) => l.id)).toEqual(['main', B]);
    expect(writes).toEqual([['notion', 'notion:' + B, 'notionKeys']]);
    expect(connections(x)).toEqual([at('new', a, 'Office'), at('new', b, 'Home'), { token: K2 }]);
    expect(keys(x)[0]).toEqual({ id, name: 'Company', workspace: 'Test space', token: 'new' });
    expect(JSON.stringify([...x.stored])).not.toContain(K1);
  });
  it('taken back while Notion is asked: nothing is changed', async () => {
    const x = await ready(), before = structuredClone([...x.stored]);
    notion.keys.set('new', new Set([a, b]));
    let wanted = true;
    notion.before = (_m, path) => { if (path.startsWith('/data_sources')) wanted = false; };
    expect(await go(x.m.replaceKey(keys(x)[0]!.id, 'new', () => wanted))).toBeUndefined();
    expect([...x.stored]).toEqual(before);
  });
  it('a list that is connected with the old key meanwhile is checked too', async () => {
    const x = await ready(), before = connections(x);
    notion.keys.set('new', new Set([a, b]));
    notion.before = (_m, path, _b, key) => { if (key === 'new' && path.startsWith('/data_sources')) x.stored.set('notion:' + C, at(K1, c, 'Spare')); };
    await expect(go(x.m.replaceKey(keys(x)[0]!.id, 'new'))).rejects.toThrow('cannot open "Spare"');
    expect(connections(x).slice(0, 2)).toEqual(before.slice(0, 2));
  });
  it('the sync goes on with the new key and reads nothing twice', async () => {
    const x = await ready();
    await go((await x.save(line('a1')))());
    notion.keys.set('new', new Set([a, b])).delete(K1);
    await go(x.m.replaceKey(keys(x)[0]!.id, 'new'));
    await go((await x.edit('a1', { notes: 'x' }))());
    expect([notion.rows(a).length, await x.waiting()]).toEqual([1, []]);
  });
});

describe('removing', () => {
  it('deletes the key everywhere; its lists are disconnected and keep their items', async () => {
    const x = await computer(old());
    await go((await x.save(line('a1')))());
    await x.m.settleKeys();
    x.stored.set('notion:gone', at(K1, c, 'Spare')); // of a list that is not cleaned up yet
    expect(await go(x.m.removeKey(keys(x)[0]!.id, [x.m.MAIN, B]))).toBe(true);
    expect(JSON.stringify([...x.stored])).not.toContain(K1);
    expect([connections(x), keys(x).map((k) => k.token), (await x.items()).length, notion.rows(a).length]).toEqual([[undefined, undefined, { token: K2 }], [K2], 1, 1]);
    expect(await go(x.m.removeKey('gone', []))).toBe(true);
  });
  it('does nothing when another list uses it by now', async () => {
    const x = await computer(old());
    await x.m.settleKeys();
    const before = [keys(x), connections(x)];
    expect(await go(x.m.removeKey(keys(x)[0]!.id, [x.m.MAIN]))).toBe(false);
    expect([keys(x), connections(x)]).toEqual(before);
  });
  it('interrupted between its writes, the key is gone all the same and does not come back', async () => {
    const x = await computer(old()), remove = x.local.remove;
    await x.m.settleKeys();
    x.local.remove = () => new Promise(() => {});
    void x.m.removeKey(keys(x)[0]!.id, [x.m.MAIN, B]);
    await vi.advanceTimersByTimeAsync(500); for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    x.local.remove = remove;
    expect(JSON.stringify([...x.stored])).not.toContain(K1);
    await x.restart();
    expect((await x.m.overview()).lists.map((l) => l.ds)).toEqual([undefined, undefined, undefined]);
    expect(keys(x).map((k) => k.token)).toEqual([K2]);
  });
  it('Disconnect, and removing a list, keep the key', async () => {
    const x = await computer(old());
    await x.m.settleKeys();
    const before = keys(x);
    await x.m.clearConfig();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await go(x.m.removeList(B, await x.m.whatGoes(B)))).toBe(true);
    expect([keys(x), x.stored.get('notion'), x.stored.get('notion:' + B)]).toEqual([before, undefined, undefined]);
  });
});

describe('a key of the first steps', () => {
  it('goes with "Only on this computer", unless it was here before or is used by now', async () => {
    const x = await computer();
    const enter = () => x.m.enterKey(x.m.MAIN, K1, { workspace: 'Home space', name: '' }, () => true);
    expect(await enter()).toBe(true);
    expect([keys(x)[0], x.stored.get('notion')]).toMatchObject([{ name: 'Home space', draft: true }, { token: K1, draft: true }]);
    await x.m.dropDraft(x.m.MAIN);
    expect([keys(x), x.stored.get('notion')]).toEqual([[], undefined]);
    await x.m.addKey(K1, 'Mine', { workspace: 'Home space', name: '' });
    await enter();
    await x.m.dropDraft(x.m.MAIN);
    expect([keys(x).map((k) => k.name), x.stored.get('notion')]).toEqual([['Mine'], undefined]);
    // Used: from then on it is a key like any other.
    const y = await computer();
    await y.m.enterKey(y.m.MAIN, K1, { workspace: 'Home space', name: '' }, () => true);
    expect(await y.m.keepKey(K1)).toBe(true);
    expect(keys(y)[0]!.draft).toBeUndefined();
    expect(await y.m.keepKey('gone')).toBe(false);
  });
  const enter = (x: Computer, token: string) => x.m.enterKey(x.m.MAIN, token, { workspace: 'W', name: '' }, () => true);
  it('another key after it takes its place: the first one is gone in the same write, also when the second is used', async () => {
    const x = await computer(), set = x.local.set, writes: string[][] = [];
    await enter(x, K1);
    x.local.set = async (o: object) => { writes.push(Object.keys(o).sort()); return set(o); };
    await enter(x, K2);
    expect([writes, keys(x).map((k) => k.token), x.stored.get('notion')]).toEqual([[['notion', 'notionKeys']], [K2], { token: K2, draft: true }]);
    await x.m.keepKey(K2);
    await x.m.setDatabase(at(K2, b, 'Home') as Parameters<typeof x.m.setDatabase>[0]);
    expect(JSON.stringify([...x.stored])).not.toContain(K1);
  });
  it('going on without a key takes every unused one of the first steps, also on a list that is connected, and no other', async () => {
    const x = await computer({ notion: at(K1, a, 'Office') });
    await x.m.addKey(K3, 'Mine', { workspace: 'W', name: '' });
    await enter(x, K2); // only looked at
    expect(x.stored.get('notion')).toEqual(at(K1, a, 'Office'));
    await x.m.dropDraft(x.m.MAIN);
    expect([keys(x).map((k) => k.token), x.stored.get('notion')]).toEqual([[K1, K3], at(K1, a, 'Office')]);
    // Two left behind by an earlier build.
    const y = await computer({ notion: { token: K2, draft: true }, notionKeys: [K1, K2].map((token, i) => ({ id: 'k' + i, name: 'N' + i, workspace: 'W', token, draft: true })) });
    await y.m.dropDraft(y.m.MAIN);
    expect([keys(y), y.stored.get('notion')]).toEqual([[], undefined]);
  });
  it('an unused key of the first steps that another list uses by now stays', async () => {
    const x = await computer({ lists: LISTS });
    await enter(x, K1);
    x.stored.set('notion:' + B, at(K1, b, 'Home')); // by a worker of the old version
    await enter(x, K2);
    expect(keys(x).map((k) => k.token)).toEqual([K1, K2]);
    await x.m.dropDraft(x.m.MAIN);
    expect(keys(x).map((k) => k.token)).toEqual([K1]);
  });
  it('Cancel or Disconnect in Settings says that the key stays, so the first steps do not take it away later', async () => {
    const x = await computer();
    await enter(x, K1);
    await x.m.leaveKey(x.m.MAIN);
    expect([keys(x).map((k) => [k.token, k.draft]), x.stored.get('notion')]).toEqual([[[K1, undefined]], undefined]);
    await enter(x, K1);
    await x.m.dropDraft(x.m.MAIN);
    expect(keys(x).map((k) => k.token)).toEqual([K1]);
  });
});

describe('the name of the database', () => {
  it('follows Notion with the next sync, without a request of its own', async () => {
    const x = await computer(old());
    await go(x.open());
    const count = async () => { notion.calls.length = 0; await go(x.open()); return notion.calls.length; };
    await vi.advanceTimersByTimeAsync(60_000);
    const before = await count();
    notion.sources.get(a)!.title = 'Office 2027';
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await count()).toBe(before);
    expect(connections(x)).toEqual([at(K1, a, 'Office 2027'), at(K1, b, 'Home'), { token: K2 }]);
  });
});
