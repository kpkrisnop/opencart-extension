import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LIST_COLORS, type List } from '../src/lib/lists';
import { answer } from './answers';
import { apart, ratio, tokens } from './contrast';
import { computer, line } from './sync-client';

// Several lists on one computer: what is kept where. The sync between them and Notion is in lists-sync.test.ts.
beforeEach(() => { vi.stubGlobal('fetch', () => { throw new Error('no request belongs here'); }); return () => vi.unstubAllGlobals(); });

describe('the lists of a computer', () => {
  it('one list, named after its Notion database, and nothing is written', async () => {
    const c = await computer();
    expect(await c.m.getLists()).toEqual([{ id: 'main', name: 'My list', color: 'blue' }]);
    expect(await c.m.currentList()).toBe('main');
    await c.m.setConfig({ token: 'secret_key', dataSourceId: 'ds', databaseName: 'River Group' });
    expect(await c.m.getLists()).toEqual([{ id: 'main', name: 'River Group', color: 'blue' }]);
    expect([...c.stored.keys()]).toEqual(['notion']);
  });
  it('a new list gets its own id and an unused colour; its name must be new', async () => {
    const c = await computer(), made: List[] = [];
    for (const name of ['Private', ' Work  shop ', 'Ideas', 'Four', 'Five', 'Six']) made.push(await c.m.addList(name));
    expect(made.map((l) => l.name).slice(0, 2)).toEqual(['Private', 'Work shop']);
    expect(made.map((l) => l.color)).toEqual(['purple', 'green', 'brown', 'teal', 'slate', 'blue']);
    expect(new Set(made.map((l) => l.id)).size).toBe(6);
    await expect(c.m.addList('private')).rejects.toThrow('already a list called "private"');
    await expect(c.m.addList('  ')).rejects.toThrow('Type a name');
    await c.m.changeList(c.m.MAIN, { name: 'River', color: 'teal' });
    await expect(c.m.changeList(made[0]!.id, { name: 'RIVER' })).rejects.toThrow('already');
    await c.restart();
    expect((await c.m.getLists()).map((l) => [l.name, l.color]).slice(0, 2)).toEqual([['River', 'teal'], ['Private', 'purple']]);
  });
  it('lists made at the same time are all kept', async () => {
    const c = await computer();
    await Promise.all(['a', 'b', 'c', 'd'].map((n) => c.m.addList(n)));
    expect((await c.m.getLists()).map((l) => l.name)).toEqual(['My list', 'a', 'b', 'c', 'd']);
  });
  it('the list used last is remembered; one that is gone gives the first', async () => {
    const c = await computer(), b = await c.m.addList('B');
    await c.m.setCurrentList(b.id);
    await c.restart();
    expect(await c.m.currentList()).toBe(b.id);
    await expect(c.m.setCurrentList('nowhere' as typeof b.id)).rejects.toThrow('no longer on this computer');
    c.stored.delete('lists');
    expect(await c.m.currentList()).toBe('main');
  });
  it('holds id, name and colour, never a key, also when something else was stored', async () => {
    const c = await computer({ lists: [{ id: 'x1', name: 'X', color: 'red', token: 'secret_key' }, null, { id: 5 }, 'main'] });
    expect(await c.m.getLists()).toEqual([{ id: 'main', name: 'My list', color: 'blue' }, { id: 'x1', name: 'X', color: 'blue' }]);
    const b = await c.m.addList('B');
    await c.m.of(b.id).setConfig({ token: 'secret_key', dataSourceId: 'ds' });
    await c.m.setConfig({ token: 'secret_key' });
    await c.m.addList('C');
    expect(JSON.stringify(c.stored.get('lists'))).not.toContain('secret');
  });
});

it('the colours carry white text, differ from each other, and are neither the yellow nor the red', () => {
  const all = Object.values(LIST_COLORS);
  for (const [i, c] of all.entries()) {
    expect(ratio(c, '#ffffff'), c).toBeGreaterThanOrEqual(4.5);
    for (const other of all.slice(i + 1)) expect(apart(c, other), c + ' ' + other).toBeGreaterThan(5);
    for (const mode of ['light', 'dark'] as const) for (const t of ['red', 'low']) expect(apart(c, tokens[mode][t]!), `${c} ${mode} ${t}`).toBeGreaterThan(8);
  }
});

describe('what a list holds', () => {
  it('the first list keeps the database and entries it had; every other list has its own', async () => {
    const c = await computer(), b = await c.m.addList('B'), B = c.m.of(b.id);
    expect([c.m.db.name, B.db.name, c.m.db.verno, B.db.verno, c.m.db.list, B.db.list]).toEqual(['opencart', 'opencart-' + b.id, 4, 4, 'main', b.id]);
    await c.m.setConfig({ token: 'k1' }); await B.setConfig({ token: 'k2' });
    await c.m.setNotionColors({ tags: { a: 'blue' }, projects: {} }); await B.setNotionColors({ tags: { b: 'pink' }, projects: {} });
    const { addedBy: _a, priceBy: _p, ...old } = line('old');
    await c.m.importItems(JSON.stringify([old])); await B.importItems(JSON.stringify([{ ...old, id: 'other' }]));
    expect([...c.stored.keys()].sort()).toEqual(['imported', 'imported:' + b.id, 'lists', 'notion', 'notion:' + b.id, 'notionColors', 'notionColors:' + b.id].sort());
    expect([c.stored.get('imported'), c.stored.get('imported:' + b.id)]).toEqual([['old'], ['other']]);
    await B.clearConfig(); await B.setNotionColors(null);
    expect([await c.m.getConfig(), await B.getConfig(), await c.m.getNotionColors(), await B.getNotionColors()]).toEqual([{ token: 'k1' }, null, { tags: { a: 'blue' }, projects: {} }, null]);
  });
  it('the same product in two lists: two lines that know nothing of each other', async () => {
    const c = await computer(), B = c.m.of((await c.m.addList('B')).id);
    const save = (id: string) => ({ ...line('1', { project: null, status: 'want', capturedFrom: 'item' }), id });
    expect((await c.m.saveItems([save('a')])).saved).toHaveLength(1);
    expect(await B.saveItems([save('b')])).toMatchObject({ saved: [{ merged: false }], duplicates: [] });
    expect((await B.saveItems([save('c')])).duplicates).toMatchObject([{ lines: [{ id: 'b' }] }]);
    await answer((a) => B.saveItems([save('c')], a), 'add');
    expect([(await c.m.db.items.toArray()).map((i) => [i.id, i.qty]), (await B.db.items.toArray()).map((i) => [i.id, i.qty])]).toEqual([[['a', 1]], [['b', 2]]]);
    await B.deleteItems(['b'], 'ds');
    expect([await c.m.db.items.count(), await c.m.db.deleted.count(), await B.db.items.count(), await B.db.deleted.count()]).toEqual([1, 0, 0, 1]);
  });
  it('the name goes only on older items of the list that was asked about', async () => {
    const c = await computer(), B = c.m.of((await c.m.addList('B')).id);
    const { addedBy: _a, priceBy: _p, ...old } = line('1');
    await c.m.db.items.put(old); await B.db.items.put(old);
    expect([await c.m.nameItems('Som'), await B.countUnnamed()]).toEqual([1, 1]);
  });
});
