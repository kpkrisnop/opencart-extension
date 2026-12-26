import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Item } from '../src/lib/schema';
import { PROPERTIES } from '../src/sinks/rows';
import { cell, NotionSim, plain } from './notion-sim';
import { computer, full, go, stopAt, turns, type Computer } from './sync-client';

// Undo after a delete. What can go wrong, and where it is tested:
//  - the row is not asked to go yet, is in the trash, was refused, or the answer got lost ("whatever became of the row")
//  - an edit was not sent yet, or someone changed the row in Notion before it went ("whatever became of the row")
//  - someone else deleted it too: Undo does not take that back in silence ("someone else")
//  - what someone else trashed first must not take an item away later: after Undo of a move, or an import ("trashed by someone else first")
//  - Undo comes between any two requests of a pass, and the worker stops there ("during a pass")
//  - the worker stops at any step of Undo ("stopped at any step")
//  - the list is disconnected, connected again or removed meanwhile ("the list")
//  - two windows, a second click, deleted again right after Undo ("two windows")
//  - an item that came from a move, and Undo of that move ("a move")
//  - all of it in any order, with a second computer and a person in Notion ("in any order")
let notion: NotionSim, ds: string;
beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 24, 3, 0, 10), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.stubGlobal('navigator', {});
  notion = new NotionSim();
  ds = notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id;
  vi.stubGlobal('fetch', notion.fetch);
  return () => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); };
});
const minutes = (n: number) => vi.setSystemTime(Date.now() + n * 60_000);
const idOf = (p: any) => plain(notion.show(p).properties['Item ID']);
const rows = () => notion.rows(ds).map((p) => { const x = notion.show(p).properties; return [idOf(p), x.Qty.number, plain(x.Notes)]; }).sort();
/** Also those in the trash. */
const pages = (id: string) => [...notion.pages.values()].filter((p) => idOf(p) === id);
const brief = async (c: Computer) => (await c.items()).map((i) => [i.id, i.qty, i.notes]);
/** The old worker is gone, with all it was waiting for. */
const again = async (c: Computer) => { const now = Date.now(); vi.clearAllTimers(); vi.setSystemTime(now); await c.restart(); };
async function one(...items: Item[]) {
  const c = await computer();
  await c.connect(ds);
  await go((await c.save(...(items.length ? items : [full('1'), full('2')])))());
  minutes(5);
  return c;
}
const undo = (c: Computer, by: string, key?: string) => go(c.m.runOrder({ from: c.m.MAIN, to: c.m.MAIN, ids: [], undo: by }, key));
async function settled(c: Computer) {
  for (let i = 0; i < 3; i++) { minutes(6); await go(c.open()); }
  expect(await c.waiting()).toEqual([]);
  expect(rows()).toEqual(await brief(c));
}

it('without Notion: everything is as it was, to the letter, and only once', async () => {
  const c = await computer(), all = [full('1'), full('2'), full('3')];
  await c.save(...all);
  const by = await c.del('1', '3');
  expect(await c.items()).toEqual([all[1]]);
  const r = await undo(c, by);
  expect([r.moved!.done, r.moved!.left, await c.items(), await c.m.db.deleted.count()]).toEqual([['1', '3'], [], all, 0]);
  await c.edit('1', { qty: 7 });
  expect((await undo(c, by)).moved!.done).toEqual([]);
  expect((await c.item('1'))!.qty).toBe(7);
});

describe('whatever became of the row', () => {
  const states: [string, (c: Computer) => Promise<unknown>][] = [
    ['not asked to go yet', async () => {}],
    ['in the trash', (c) => go(c.open())],
    ['in the trash, and the worker was stopped after that', async (c) => { await go(c.open()); await again(c); }],
    ['offline', async (c) => { notion.offline = true; await go(c.open()); notion.offline = false; }],
    ['refused', async (c) => { notion.failures.push({ method: 'PATCH', path: /^\/pages/, status: 403 }); await go(c.open()); }],
    ['refused, Notion was busy', async (c) => { notion.failures.push({ method: 'PATCH', path: /^\/pages/, status: 503, times: 9 }); await go(c.open()); notion.failures = []; }],
    ['in the trash, but no answer came', async (c) => { notion.after = (m) => { if (m === 'PATCH') { notion.offline = true; } }; await go(c.open()); notion.after = undefined; notion.offline = false; }],
  ];
  it.each(states)('%s: the same row, the edit that was not sent, and what someone changed in Notion', async (_, state) => {
    const c = await one(), page = pages('1')[0]!, before = (await c.item('1'))!;
    await c.edit('1', { qty: 9 });
    minutes(1);
    notion.edit(page.id, { Status: cell.select('bought'), Notes: cell.text('paid by Dad') });
    const by = await c.del('1');
    await state(c);
    expect(await c.item('1')).toBeUndefined();
    const r = await undo(c, by);
    expect([r.moved!.done, r.moved!.left]).toEqual([['1'], []]);
    await settled(c);
    const { updatedAt: _u, ...now } = (await c.item('1'))!, { updatedAt: _v, ...was } = before;
    expect(now).toEqual({ ...was, qty: 9, status: 'bought', notes: 'paid by Dad' });
    expect(pages('1').map((p) => [p.id, p.in_trash])).toEqual([[page.id, false]]);
    // Everybody else has it too.
    const other = await computer();
    await other.connect(ds);
    await go(other.open());
    expect(await brief(other)).toEqual(await brief(c));
  });
  it('nobody changed it: nothing about it is different, also the time of the last change', async () => {
    const c = await one(), before = await c.items(), by = await c.del('1', '2');
    await go(c.open());
    expect(rows()).toEqual([]);
    await undo(c, by);
    await settled(c);
    expect(await c.items()).toEqual(before);
  });
  it('the first tries to take it out of the trash fail: it stays, counts as waiting, and comes out later', async () => {
    const c = await one(), by = await c.del('1');
    await go(c.open());
    notion.failures.push({ method: 'PATCH', path: /^\/pages/, status: 403, times: 3 }); // two of them in the first pass
    expect((await undo(c, by)).moved!.done).toEqual(['1']);
    await go(c.m.requestSync());
    expect([await c.waiting(), rows().length]).toEqual([['1'], 1]);
    await again(c);
    await settled(c);
    expect([rows().length, pages('1').length]).toEqual([2, 1]);
  });
  it('deleted for good from the trash meanwhile: it gets a new row', async () => {
    const c = await one(), by = await c.del('1');
    await go(c.open());
    notion.pages.delete(pages('1')[0]!.id);
    await undo(c, by);
    await settled(c);
    expect(rows().length).toBe(2);
  });
  it('its row was still being made: one row in the end', async () => {
    const c = await one();
    notion.failures.push({ method: 'POST', path: /^\/pages$/, status: 502, after: true });
    notion.index = new Map(notion.pages);
    await go((await c.save(full('3')))());
    const by = await c.del('3');
    await go(c.open());
    await undo(c, by);
    notion.index = undefined;
    await settled(c);
    expect([rows().length, notion.rows(ds).filter((p) => idOf(p) === '3').length]).toEqual([3, 1]);
  });
  it('its row was never read here, and the delete was refused: what was typed here still counts', async () => {
    const c = await one();
    await c.m.db.rows.clear(); // as after an import
    await c.edit('1', { qty: 9 });
    minutes(1);
    const by = await c.del('1');
    notion.failures.push({ method: 'PATCH', path: /^\/pages/, status: 403 });
    await go(c.open());
    await undo(c, by);
    await settled(c);
    expect([await brief(c), pages('1').length]).toEqual([[['1', 9, 'mine'], ['2', 4, 'mine']], 1]);
  });
  it('someone else made a new row for the deleted item, as the Undo of 1.8.0 does: it arrives', async () => {
    const c = await one();
    await c.del('1');
    await go(c.open());
    minutes(1);
    notion.addRow(ds, { Name: cell.title('Item 1'), 'Item ID': cell.text('1'), Qty: cell.number(3) });
    await settled(c);
    expect((await c.item('1'))!.qty).toBe(3);
  });
  it('without Undo nothing stays behind: the row goes, and what was kept is deleted with a later delete', async () => {
    const c = await one();
    await c.del('1');
    await go(c.open());
    expect([await c.m.db.deleted.count(), await c.m.db.rows.count()]).toEqual([1, 2]);
    minutes(61);
    await c.del('2');
    await go(c.open());
    expect([(await c.m.db.deleted.toArray()).map((d) => d.id), (await c.m.db.rows.toArray()).map((r) => r.id)]).toEqual([['2'], ['2']]);
  });
  it('restored by hand in Notion without Undo: it comes back, as before', async () => {
    const c = await one();
    await c.del('1');
    await go(c.open());
    minutes(1);
    notion.trash(pages('1')[0]!.id, false);
    await settled(c);
    expect((await c.items()).map((i) => i.id)).toEqual(['1', '2']);
    expect((await c.m.db.rows.toArray()).some((r) => r.trashed)).toBe(false);
  });
});

describe('someone else', () => {
  it.each(['before the sync', 'after the sync'])('deleted it in Notion first, Undo %s: it stays deleted, and that is said', async (when) => {
    const c = await one(), page = pages('1')[0]!;
    notion.trash(page.id);
    const by = await c.del('1', '2');
    if (when === 'after the sync') await go(c.open());
    const r = await undo(c, by);
    expect([r.moved!.done, r.moved!.left.map((i) => i.name)]).toEqual([['2'], ['Item 1']]);
    await vi.advanceTimersByTimeAsync(2000); await turns();
    const [note] = [...c.stored].filter(([k]) => k.startsWith('moveOrder:')).map(([, v]) => (v as any).said);
    expect(note).toEqual({ title: '"Item 1" was not put back', text: 'It was deleted in Notion meanwhile.', list: c.m.MAIN });
    await settled(c);
    expect([page.in_trash, (await c.items()).map((i) => i.id)]).toEqual([true, ['2']]);
  });
  it('the page around the database is in the trash for a while: a delete made then still counts after it', async () => {
    const c = await one();
    notion.home.in_trash = true;
    await c.del('1');
    await go(c.open());
    notion.home.in_trash = false;
    await settled(c);
    expect([(await c.items()).map((i) => i.id), rows().length]).toEqual([['2'], 1]);
  });
  it('another computer had it too: it goes there and comes back, with an edit made there meanwhile on another item', async () => {
    const c = await one(), d = await computer();
    await d.connect(ds);
    await go(d.open());
    const by = await c.del('1');
    await go(c.open()); minutes(6); await go(d.open());
    expect((await d.items()).map((i) => i.id)).toEqual(['2']);
    await go((await d.edit('2', { qty: 5 }))());
    await undo(c, by);
    await settled(c);
    await go(d.open());
    expect(await brief(d)).toEqual(await brief(c));
    expect(pages('1').length).toBe(1);
  });
});

describe('trashed by someone else first, and not noticed here', () => {
  const trashed = async () => { const c = await one(); await go(c.open()); minutes(1); notion.trash(pages('1')[0]!.id); return c; };
  it.each(['only here', 'in Notion too'])('moved, both lists synced, and undone: the item stays and gets a row (other list %s)', async (other) => {
    const c = await trashed(), a = c.m.MAIN, b = (await c.m.addList('B')).id, B = c.on(b);
    if (other === 'in Notion too') await B.connect(notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id);
    const r = await c.m.moveItems(a, b, ['1']);
    await go(c.open()); await go(B.open());
    expect((await go(c.m.runOrder({ from: a, to: b, ids: [], undo: r.by }))).moved!.done).toEqual(['1']);
    await settled(c);
    expect([(await c.items()).map((i) => i.id), await B.items()]).toEqual([['1', '2'], []]);
  });
  it.each([1, 90])('deleted, then imported from a backup %i minutes later: it stays', async (wait) => {
    const c = await one(), text = JSON.stringify(await c.items());
    minutes(1);
    notion.trash(pages('1')[0]!.id);
    await c.del('1');
    await go(c.open());
    minutes(wait);
    const { changed } = await c.m.importItems(text);
    await go(c.m.requestSync({ ids: changed }));
    await settled(c);
    expect((await c.items()).map((i) => i.id)).toEqual(['1', '2']);
  });
  it('nothing is kept about such a row, so no way back onto the list meets it', async () => {
    const c = await trashed();
    await c.del('1');
    await go(c.open());
    expect((await c.m.db.rows.toArray()).map((r) => r.id)).toEqual(['2']);
  });
  it.each(['before the sync', 'after the sync'])('Undo of the delete %s, and the worker stops at any step: it is said at the next start', async (when) => {
    for (let n = 1, ended = false; !ended; n++) {
      notion = new NotionSim();
      ds = notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id;
      vi.stubGlobal('fetch', notion.fetch);
      const c = await trashed(), by = await c.del('1', '2');
      if (when === 'after the sync') await go(c.open());
      const back = stopAt(c, n, c.m.MAIN);
      void c.m.runOrder({ from: c.m.MAIN, to: c.m.MAIN, ids: [], undo: by }).then(() => { ended = true; });
      await turns(60); await vi.advanceTimersByTimeAsync(9000); await turns(60);
      back(); await again(c);
      const said = () => [...c.stored].filter(([k]) => k.startsWith('moveOrder:')).map(([, v]) => (v as any).said?.title);
      if (said().length) {
        await go(c.m.resumeOrders());
        await vi.advanceTimersByTimeAsync(2000); await turns();
        expect(said(), 'stopped at ' + n).toEqual(['"Item 1" was not put back']);
        await settled(c);
        expect((await c.items()).map((i) => i.id), 'stopped at ' + n).toEqual(['2']);
      }
      c.m.closeAll();
      expect(n).toBeLessThan(150);
    }
  });
  it('deleted again by hand while Undo was interrupted: that is no news', async () => {
    const c = await one(), by = await c.del('1');
    await c.m.undoDelete(c.m.MAIN, by); // and the worker stops
    await c.edit('2', { qty: 7 });
    await c.del('1');
    const r = await undo(c, by);
    expect([r.moved!.done, r.moved!.left]).toEqual([[], []]);
    await settled(c);
    expect(await brief(c)).toEqual([['2', 7, 'mine']]);
  });
  it('edited after Undo was interrupted: the next start does not take the edit back', async () => {
    const c = await one(), by = await c.del('1');
    await c.m.undoDelete(c.m.MAIN, by);
    await c.edit('1', { qty: 7 });
    expect((await undo(c, by)).moved!.done).toEqual(['1']);
    await settled(c);
    expect((await c.item('1'))!.qty).toBe(7);
  });
});

it.each([false, true])('during a pass: Undo between any two requests of it (the worker stops there: %s)', async (restart) => {
  let during = true;
  for (let n = 1; during; n++) {
    notion = new NotionSim();
    ds = notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id;
    vi.stubGlobal('fetch', notion.fetch);
    const c = await one();
    await c.edit('2', { qty: 9 });
    minutes(1);
    notion.edit(pages('1')[0]!.id, { Notes: cell.text('theirs') });
    const by = await c.del('1', '2');
    let calls = 0, back: Promise<unknown> | undefined;
    notion.before = async () => {
      if (++calls !== n) return;
      await (back = c.m.undoDelete(c.m.MAIN, by));
      if (restart) await new Promise(() => {});
    };
    const pass = c.open().catch(() => {});
    if (restart) await vi.advanceTimersByTimeAsync(20_000); else await go(pass);
    during = !!back;
    await back;
    notion.before = undefined;
    if (restart) await again(c);
    if (during) {
      await settled(c);
      expect([await brief(c), pages('1').length, pages('2').length], 'request ' + n).toEqual([[['1', 4, 'theirs'], ['2', 9, 'mine']], 1, 1]);
    }
    c.m.closeAll();
    expect(n).toBeLessThan(80);
  }
});

it.each(['not sent', 'in the trash', 'refused'])('stopped at any step of Undo (%s): the next start finishes it', async (state) => {
  for (let n = 1, ended = false; !ended; n++) {
    notion = new NotionSim();
    ds = notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id;
    vi.stubGlobal('fetch', notion.fetch);
    const c = await one();
    await c.edit('1', { qty: 9 });
    const by = await c.del('1', '2');
    if (state === 'refused') notion.failures.push({ method: 'PATCH', path: /^\/pages/, status: 503, times: 99 });
    if (state !== 'not sent') await go(c.open());
    notion.failures = [];
    const back = stopAt(c, n, c.m.MAIN);
    void c.m.runOrder({ from: c.m.MAIN, to: c.m.MAIN, ids: [], undo: by }).then(() => { ended = true; });
    await turns(60); await vi.advanceTimersByTimeAsync(9000); await turns(60);
    back(); await again(c);
    const began = [...c.stored.keys()].some((k) => k.startsWith('moveOrder:'));
    await go(c.m.resumeOrders());
    if (!began && !ended) await undo(c, by); // the click never arrived, so the button is still there
    await settled(c);
    expect([await brief(c), pages('1').length, pages('2').length, [...c.stored.keys()].filter((k) => k.startsWith('moveOrder:'))], 'stopped at ' + n).toEqual([[['1', 9, 'mine'], ['2', 4, 'mine']], 1, 1, []]);
    c.m.closeAll();
    expect(n).toBeLessThan(150);
  }
});

describe('the list', () => {
  it.each([['not sent', false], ['in the trash', true]])('is disconnected before Undo and connected again after it (%s): the edit is still there', async (_, sent) => {
    const c = await one();
    await c.edit('1', { qty: 9 });
    const by = await c.del('1');
    if (sent) await go(c.open());
    await c.m.clearConfig();
    expect((await undo(c, by)).moved!.done).toEqual(['1']);
    await c.connect(ds);
    await settled(c);
    expect([await brief(c), pages('1').length]).toEqual([[['1', 9, 'mine'], ['2', 4, 'mine']], 1]);
  });
  it('was not connected, and is connected before Undo: the item is back from Notion, and gets its price history', async () => {
    const c = await one();
    await c.m.clearConfig();
    const history = (await c.item('1'))!.priceHistory, by = await c.del('1');
    await c.connect(ds);
    await go(c.open());
    expect((await c.item('1'))!.priceHistory.length).toBeLessThan(history.length);
    await undo(c, by);
    await settled(c);
    expect((await c.item('1'))!.priceHistory).toEqual(history);
  });
  it('is removed before Undo: that is said, and its database is not made again', async () => {
    const c = await one(), b = (await c.m.addList('B')).id, B = c.on(b);
    await B.save(full('9'));
    const by = await B.del('9');
    expect(await go(c.m.removeList(b, await c.m.whatGoes(b)))).toBe(true);
    const r = await go(c.m.runOrder({ from: b, to: b, ids: [], undo: by }));
    expect([r.moved, r.error]).toEqual([undefined, c.m.GONE]);
    expect((await c.databases()).sort()).toEqual(['opencart']);
  });
});

describe('two windows', () => {
  it('delete the same item: it is one delete, and the Undo of the first one takes it back', async () => {
    const c = await one(), first = await c.del('1', '2'), second = await c.del('2');
    expect((await undo(c, second)).moved!.done).toEqual([]);
    expect((await undo(c, first)).moved!.done).toEqual(['1', '2']);
    await settled(c);
    expect(rows().length).toBe(2);
  });
  it.each([false, true])('deleted, back, and deleted again before the sync has looked (in between: %s): the last click counts', async (sent) => {
    const c = await one(), page = pages('1')[0]!;
    let by = await c.del('1');
    if (sent) { // asked to go, and the worker stopped before it noted that
      notion.after = (m) => { if (m === 'PATCH') return new Promise(() => {}); };
      void c.open().catch(() => {});
      while (!page.in_trash) { await vi.advanceTimersByTimeAsync(50); await turns(5); }
      notion.after = undefined;
      await again(c);
      expect(page.in_trash).toBe(true);
    }
    await c.m.undoDelete(c.m.MAIN, by);
    by = await c.del('1');
    await go(c.open());
    expect([page.in_trash, await c.item('1')]).toEqual([true, undefined]);
    await undo(c, by);
    await settled(c);
    expect([page.in_trash, rows().length, pages('1').length]).toEqual([false, 2, 1]);
    await c.del('1');
    await settled(c);
    expect(rows().length).toBe(1);
  });
});

describe('a move', () => {
  it('brought the item here: Undo of the delete puts it back here, and Undo of the move then still works', async () => {
    const c = await one(), a = c.m.MAIN, b = (await c.m.addList('B')).id, B = c.on(b), before = await c.items();
    const r = await go(c.m.runOrder({ from: a, to: b, ids: ['1'] })), line = r.moved!.done[0]!, was = await B.item(line), by = await B.del(line);
    const u = await go(c.m.runOrder({ from: b, to: b, ids: [], undo: by }));
    expect([u.moved!.done, await B.item(line)]).toEqual([[line], was]);
    expect((await go(c.m.runOrder({ from: a, to: b, ids: [], undo: r.moved!.by }))).moved!.done).toEqual(['1']);
    expect([await c.items(), await B.items()]).toEqual([before, []]);
  });
  it('the item was deleted here, and the move is undone meanwhile: it is on one list only', async () => {
    const c = await one(), a = c.m.MAIN, b = (await c.m.addList('B')).id, B = c.on(b);
    const r = await go(c.m.runOrder({ from: a, to: b, ids: ['1'] })), by = await B.del(r.moved!.done[0]!);
    expect((await go(c.m.runOrder({ from: a, to: b, ids: [], undo: r.moved!.by }))).moved!.left.length).toBe(1);
    await go(c.m.runOrder({ from: b, to: b, ids: [], undo: by }));
    expect([(await c.items()).map((i) => i.id), (await B.items()).length]).toEqual([['2'], 1]);
  });
  it('is undone after its delete reached Notion: the old row comes back, with what someone changed on it', async () => {
    const c = await one(), a = c.m.MAIN, b = (await c.m.addList('B')).id, page = pages('1')[0]!;
    const r = await c.m.moveItems(a, b, ['1']);
    notion.edit(page.id, { Notes: cell.text('theirs') }); // "bought" would keep it: bought-back.test.ts
    await go(c.open());
    expect(page.in_trash).toBe(true);
    await go(c.m.runOrder({ from: a, to: b, ids: [], undo: r.by }));
    await settled(c);
    expect([(await c.item('1'))!.notes, pages('1').map((p) => p.in_trash)]).toEqual(['theirs', [false]]);
  });
  it.each([[true, 1], [false, undefined]])('is undone while the list it came from is disconnected (%s) or the other one: no edit is lost, and what comes back is counted', async (source, stay) => {
    const ds2 = notion.addSource({ Name: { title: {} }, ...PROPERTIES }).id;
    const c = await one(), a = c.m.MAIN, b = (await c.m.addList('B')).id, B = c.on(b);
    await B.connect(ds2);
    await c.edit('1', { qty: 9 });
    const r = await c.m.moveItems(a, b, ['1']);
    await go(B.open());
    await c.m.of(source ? b : a).clearConfig();
    const u = await go(c.m.runOrder({ from: a, to: b, ids: [], undo: r.by }));
    expect([u.moved!.done, u.moved!.stay]).toEqual([['1'], stay]);
    if (!source) await c.connect(ds);
    await settled(c);
    expect([await brief(c), pages('1').length]).toEqual([[['1', 9, 'mine'], ['2', 4, 'mine']], 1]);
  });
});

it.each(Array.from({ length: 80 }, (_, i) => i + 1))('deletes, Undo, edits, syncs, errors and stops in any order, seed %i', async (seed) => {
  let s = seed * 104729;
  const rnd = (n: number) => { s = (s * 1103515245 + 12345) % 2147483648; return Math.floor((s / 2147483648) * n); };
  const c = await one(full('1'), full('2'), full('3')), d = await computer(), log: string[] = [];
  await d.connect(ds);
  await go(d.open());
  /** What this computer should have: the quantity of each item. Notes are changed by the others only. */
  const want = new Map([['1', 4], ['2', 4], ['3', 4]]), notes = new Map<string, string>();
  let last: { by: string; ids: string[] } | undefined;
  const check = async () => expect((await c.items()).map((i) => [i.id, i.qty]), log.join('\n')).toEqual([...want].sort());
  for (let step = 0; step < 35; step++) {
    const own = await c.items(), it = own[rnd(own.length)], w = rnd(12);
    if (rnd(4) === 0) notion.failures.push({ method: ['PATCH', 'POST', 'GET'][rnd(3)]!, path: /./, ...[{ status: 403 }, { status: 502 }, { status: 502, after: true }, { status: 503, times: 6 }][rnd(4)]! });
    if (w < 3 && it) { const q = 1 + rnd(9), tell = await c.edit(it.id, { qty: q }); want.set(it.id, q); if (rnd(2)) void tell().catch(() => {}); log.push(`qty ${it.id} ${q}`); }
    else if (w < 6 && it) {
      const ids = own.filter(() => rnd(2)).map((i) => i.id);
      last = { by: await c.del(...ids), ids: ids.map((id) => id + ':' + want.get(id)) };
      ids.forEach((id) => want.delete(id));
      log.push('delete ' + ids);
      if (rnd(2)) void c.m.requestSync().catch(() => {});
    } else if (w < 9 && last) {
      const stop = rnd(3) === 0, key = 'moveOrder:' + step;
      log.push('undo' + (stop ? ', stopped' : ''));
      if (stop) {
        const back = stopAt(c, 2 + rnd(20), c.m.MAIN);
        void c.m.runOrder({ from: c.m.MAIN, to: c.m.MAIN, ids: [], undo: last.by }, key).catch(() => {});
        await turns(60); await vi.advanceTimersByTimeAsync(rnd(4000)); await turns(60);
        back(); await again(c); await go(c.m.resumeOrders());
      } else await undo(c, last.by, key);
      for (const x of last.ids) { const [id, q] = x.split(':') as [string, string]; want.set(id, Number(q)); }
      last = undefined;
    } else if (w === 9) {
      const live = notion.rows(ds), page = live[rnd(live.length)];
      if (page) { notion.edit(page.id, { Notes: cell.text('hand ' + step) }); notes.set(idOf(page), 'hand ' + step); log.push('hand ' + idOf(page)); }
    } else if (w === 10) { log.push('other computer'); await go(d.open()).catch(() => {}); }
    else { log.push('sync'); if (rnd(2)) await go(c.open()); else void c.open().catch(() => {}); }
    await check();
    if (rnd(3) === 0) { log.push('stop'); await again(c); await go(c.m.resumeOrders()); }
    if (rnd(3) === 0) minutes(rnd(4));
    if (rnd(3) === 0) await vi.advanceTimersByTimeAsync(rnd(3000));
  }
  notion.failures = [];
  await again(c); await go(c.m.resumeOrders());
  await settled(c);
  minutes(6); await go(d.open());
  await check();
  expect(await brief(d), log.join('\n')).toEqual(await brief(c));
  for (const i of await c.items()) {
    expect(i.priceHistory, log.join('\n')).toEqual(full(i.id).priceHistory);
    expect(i.notes, log.join('\n')).toBe(notes.get(i.id) ?? 'mine');
    expect(pages(i.id).length, log.join('\n')).toBe(1);
  }
});
