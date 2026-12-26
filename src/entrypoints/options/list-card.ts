import { dbOf } from '@/lib/db';
import { downloadText, exportName, toJSON } from '@/lib/export';
import { changeList, getList, LIST_COLORS, LISTS_KEY, locked, MAIN, type List, type ListColor } from '@/lib/lists';
import { workerIsOld, type Message } from '@/lib/messages';
import { keyNameOf, type ListUse, type ShownKey } from '@/sinks/keys';
import { adoptDatabase, createDatabase, databaseOf, explain, type Stop, type Target } from '@/sinks/notion';
import { whatGoes } from '@/sinks/remove';
import { connector, syncAll, type Found } from '@/ui/connect';
import { icon } from '@/ui/icons';
import { listRow, type ListInfo } from '@/ui/lists';
import { question } from '@/ui/move';
import { mountSync } from '@/ui/sync';
import { button, el, folding, keyForm, many, message, nameField, put } from './parts';

/** All that the page knows. Each card draws itself from it. */
export interface Page { lists: ListUse[]; keys: ShownKey[]; info: Map<string, ListInfo>; stop?: Stop }

/** The six colours. on: a colour was chosen. */
export function colorField(id: string, on: (c: ListColor) => void) {
  const set = el('fieldset', { class: 'colors' }, el('legend', {}, 'Colour'));
  const inputs = (Object.keys(LIST_COLORS) as ListColor[]).map((c) => {
    const input = el('input', { type: 'radio', name: 'color-' + id, value: c, 'data-testid': 'color-' + c }), sign = el('i');
    sign.style.background = LIST_COLORS[c];
    input.addEventListener('change', () => on(c));
    set.append(el('label', {}, input, sign, c[0]!.toUpperCase() + c.slice(1)));
    return input;
  });
  return { el: set, draw: (c: ListColor) => { for (const i of inputs) i.checked = i.value === c; } };
}

/** What the two menus show. to: "ds:<id>" a database, "page:<id>" a new one in that page, "": nothing chosen. */
interface Choice { key: string; to: string }

/** One list with its settings. Everything a card waits for belongs to its own list, so no answer can land on another one.
 *  gone: this page removed the list. */
export function listCard(list: List, gone: (name: string) => void) {
  const id = list.id;
  let page: Page = { lists: [], keys: [], info: new Map() }, use: ListUse = { list };
  /** Reads everything again and draws all cards. */
  let refresh = async () => {};
  const stopped = () => id === MAIN && !!page.stop;

  // ---- The line
  const row = el('div', { 'data-testid': 'list-row' }), line = listRow(row), where = el('small', { class: 'where' });
  const pen = button('icon pen', 'list-edit', '');
  pen.append(icon('pencil'));
  row.querySelector('span')!.append(' ', where);
  row.append(pen);

  // ---- Name and colour
  const name = nameField('list-' + id, 'list-name', (typed) => changeList(id, { name: typed }));
  const colors = colorField(id, async (color) => {
    try { await changeList(id, { color }); name.tell('Saved'); } catch (e) { name.tell(explain(e), true); }
  });

  // ---- Notion
  /** The choice of a person that is not applied yet. */
  let pick: Choice | undefined;
  /** What goes on: written on the button that was clicked. */
  let busy: 'setup' | 'sync' | undefined;
  /** Counts up when something else takes over, such as Cancel or Disconnect: what was going on then says nothing more. */
  let run = 0;
  const halt = () => { run++; busy = undefined; };
  let found: Found = null, pages: Found = null;
  /** What was said when the search for databases began. */
  let before = '';
  /** The copy question is open. */
  let asking = false;
  /** The names of what was in the menu, for a choice that waits while the databases are looked for again. */
  const titles = new Map<string, string>();
  const heading = el('h3'), lead = el('p', { class: 'lead' }, 'Only on this computer. To share it with other people or computers, add a Notion key.');
  const mark = (testid: string) => el('span', { class: 'mark', 'data-testid': testid }, 'Not applied yet');
  const keyMark = mark('key-mark'), dbMark = mark('db-mark');
  const keySel = el('select', { id: 'key-' + id, class: 'field', 'data-testid': 'key' }), dbSel = el('select', { id: 'db-' + id, class: 'field', 'data-testid': 'db' });
  const addKey = button('secondary', 'add-key', 'Add a key', () => { form.open(); draw(); });
  const keyLine = el('div', { class: 'line' }, keySel, addKey), firstKey = el('div', { class: 'line' }), keyLabel = el('label', { for: keySel.id }, 'Key ', keyMark);
  const form = keyForm(id, async (key, there) => {
    await refresh();
    tell(there ? `This key is already here, under the name "${key.name}".` : `The key "${key.name}" was added.`);
    chooseKey(key.id);
    keySel.focus();
  }, () => { draw(); (addKey.offsetParent ? addKey : keySel).focus(); });
  const look = button('secondary small', 'look-again', 'Look again', () => { tell(''); lookNow(); });
  const db = el('div', { class: 'db' }, el('label', { for: dbSel.id }, 'Database ', dbMark), dbSel,
    el('details', {}, el('summary', {}, 'The database is not in the list'), el('ol', { class: 'help' }, el('li', {}, 'First computer only: in Notion, make an empty table database.'),
      el('li', {}, 'Open the database, then its menu ••• > Connections, and add your connection.'), el('li', {}, 'Come back here. Missing columns are added to it.')), look));
  const trouble = el('div', { class: 'trouble' });
  const waitText = el('p', { 'data-testid': 'waits-text' }), apply = button('primary', 'use', 'Connect', () => connect()), keep = button('secondary', 'keep', 'Cancel', () => unpick());
  const waits = el('div', { class: 'note waits', 'data-testid': 'waits' }, waitText, el('div', { class: 'line' }, apply, keep));
  const sync = button('primary', 'sync-all', 'Sync now', () => syncNow()), off = button('secondary', 'disconnect', 'Disconnect', () => disconnect());
  const repair = button('secondary', 'repair', 'Add missing columns', () => addColumns());
  const acts = el('div', { class: 'line acts' }, sync, repair, off), msg = message('msg');
  const tell = (text: string) => put(msg, text);

  /** What the list uses now. */
  const base = (): Choice => ({ key: use.key ?? '', to: use.ds ? 'ds:' + use.ds : '' });
  const shown = () => pick ?? base();
  const keyName = (key: string) => page.keys.find((k) => k.id === key)?.name ?? '';
  const owner = (ds: string) => page.lists.find((l) => l.list.id !== id && l.ds === ds)?.list;
  const free = (to: string) => Array.isArray(found) && found.some((t) => 'ds:' + t.id === to) && !owner(to.slice(3));
  /** The database or page behind a choice. The list's own database has a name also when the key cannot see it. */
  function target(to: string): Target | undefined {
    const at = to.slice(to.indexOf(':') + 1), all = to.startsWith('page:') ? pages : found;
    return (Array.isArray(all) ? all.find((t) => t.id === at) : undefined) ?? (at && at === use.ds ? { id: at, title: use.database ?? '' } : undefined);
  }

  const notion = connector({
    list: id,
    kinds: ['data_source', 'page'],
    msg,
    looks: () => fold.open,
    asks: (open) => { asking = open; draw(); },
    show(kind, f) {
      if (Array.isArray(f)) for (const t of f) titles.set((kind === 'page' ? 'page:' : 'ds:') + t.id, t.title);
      if (kind === 'page') {
        pages = f;
        // The chosen page is no longer shared.
        if (Array.isArray(f) && pick?.to.startsWith('page:') && !target(pick.to)) { pick = { key: pick.key, to: base().to }; settle(); }
        return draw();
      }
      if (f === 'looking') before = msg.textContent ?? '';
      found = f;
      if (Array.isArray(f)) {
        const c = shown(), own = base().to, only = f.length === 1 ? 'ds:' + f[0]!.id : '';
        // What was chosen, the database in use, or the only one there is. With several nobody should set up the wrong one by a click.
        if (pick || !own) pick = { key: c.key, to: [c.to, own, only].find((to) => to && (to.startsWith('page:') || free(to))) ?? '' };
        settle();
      }
      draw();
    },
    stored: async () => {},
    say: (news) => {
      if (typeof news === 'string') { pick = undefined; halt(); }
      else if (msg.textContent && msg.textContent !== before) return; // a search that failed late: something newer was said, such as the result of a sync, and the menu tells it too
      tell(explain(news));
      draw(); // after an error the choice stays, to look again
    },
  });
  /** A choice of what is in use already is none. */
  const settle = () => { const b = base(); if (pick && (!pick.key || (pick.key === b.key && pick.to === b.to))) pick = undefined; };
  /** The databases of the key in the menu. */
  const lookNow = () => notion.resume(true);
  /** Another key in the menu: what the one before could open does not count from now on, also before the search has begun. */
  function pickKey(key: string | undefined) {
    found = pages = key || use.key ? 'looking' : null;
    void notion.pick(key);
  }
  function chooseKey(key: string) {
    const b = base();
    if (!key || (key === b.key && b.to)) { pick = undefined; pickKey(undefined); return draw(); }
    pick = { key, to: b.to };
    pickKey(key);
    draw();
  }
  keySel.addEventListener('change', () => { tell(''); chooseKey(keySel.value); });
  dbSel.addEventListener('change', () => { tell(''); pick = { key: shown().key, to: dbSel.value }; settle(); draw(); });

  async function unpick() {
    const setup = busy === 'setup' && pick?.to.startsWith('page:'), half = !use.ds && use.key && (!pick || pick.key === use.key) && !stopped(), was = use.ds, key = keyName(use.key ?? '');
    pick = undefined;
    halt();
    // A key from the first steps, or from 1.7.0, that waits for a database.
    if (half) await notion.disconnect(); else pickKey(undefined);
    await locked('connect', async () => {}); // the setup can be in its last step, which goes on
    await refresh();
    tell(use.ds !== was ? '' : setup ? 'Nothing was changed here. Notion may have made the new database already.' : use.ds ? 'Nothing was changed.' : half ? `Not connected. The key "${key}" stays under Notion keys.` : '');
    draw();
    keySel.focus();
  }
  /** A single list that was never named gives none. */
  const givenName = async () => ((await browser.storage.local.get(LISTS_KEY))[LISTS_KEY] ? (await getList(id))?.name : undefined);
  async function connect() {
    const c = shown(), t = target(c.to), was = use.ds, before = use.database, fresh = c.to.startsWith('page:');
    if (!t || busy) return;
    const mine = ++run;
    busy = 'setup';
    tell('');
    draw();
    try {
      const done = await notion.use(t, fresh ? async (token, p) => createDatabase(token, p.id, await givenName()) : adoptDatabase);
      if (mine !== run) return;
      if (done) {
        pick = undefined;
        await refresh();
        if (mine !== run) return;
        const at = `Connected to "${use.database}".`, stays = was && was !== use.ds ? ` "${before}" stays in Notion as it is.` : '';
        busy = 'sync';
        tell(at + ' Loading the shared list, then sending your items…');
        draw();
        const text = await synced();
        if (mine !== run) return;
        tell(`${at} ${text}${stays}`);
      }
    } catch (e) {
      if (mine !== run) return;
      tell(explain(e));
    }
    busy = undefined;
    draw();
    if (document.activeElement === document.body) (acts.hidden ? apply : sync).focus();
  }
  /** The error itself is in the note above. */
  const synced = async () => { const r = await syncAll(id); return `Synced ${r.synced}.${r.waiting ? ` ${r.waiting} waiting, sent with the next sync.` : ''}`; };
  async function working(fn: () => Promise<string>) {
    if (busy) return;
    const from = document.activeElement as HTMLElement | null, mine = ++run;
    busy = 'sync';
    tell('');
    draw();
    let text: string;
    try { text = await fn(); } catch (e) { text = explain(e); }
    if (mine !== run) return;
    busy = undefined;
    tell(text);
    draw();
    if (document.activeElement === document.body && from?.offsetParent) from.focus();
  }
  const syncNow = () => working(synced);
  const addColumns = () => working(async () => ((await notion.use({ id: use.ds!, title: use.database ?? '' })) ? synced() : ''));
  async function disconnect() {
    const key = keyName(use.key ?? '');
    pick = undefined;
    halt();
    try {
      await notion.disconnect();
      await refresh();
      tell(`Disconnected. The list stays here, and the Notion database is untouched. The key "${key}" stays under Notion keys.`);
    } catch (e) { tell(explain(e)); }
    draw();
    keySel.focus();
  }

  const option = (value: string, text: string, off = false) => { const o = new Option(text, value); o.disabled = off; return o; };
  /** Rebuilt only when it changed, or a menu that is open would close. */
  function options(sel: HTMLSelectElement, value: string, kids: (HTMLOptionElement | HTMLOptGroupElement)[]) {
    const next = el('select', {}, ...kids);
    if (next.innerHTML !== sel.innerHTML) sel.replaceChildren(...kids);
    if (sel.value !== value) sel.value = value;
  }
  const group = (label: string, ...kids: HTMLOptionElement[]) => { const g = document.createElement('optgroup'); g.label = label; g.append(...kids); return g; };
  function drawNotion() {
    const b = base(), c = shown(), wait = !!c.key && (c.key !== b.key || c.to !== b.to || !b.to), t = target(c.to), none = !page.keys.length;
    put(heading, use.ds ? 'Shared with Notion' : 'Share this list');
    lead.hidden = firstKey.hidden = !none;
    keyLabel.hidden = keyLine.hidden = none;
    const at = none ? firstKey : keyLine;
    if (addKey.parentNode !== at) at.append(addKey);
    addKey.hidden = !form.el.hidden;
    options(keySel, c.key, [...(b.key ? [] : [option('', 'No key, only on this computer')]), ...page.keys.map((k) => option(k.id, k.name))]);
    db.hidden = !c.key;
    keyMark.hidden = !wait || c.key === b.key;
    dbMark.hidden = !wait || !c.to || c.to === b.to;
    keySel.classList.toggle('changed', !keyMark.hidden);
    dbSel.classList.toggle('changed', !dbMark.hidden);

    // The connected database is in the menu from the start, whatever the key can see.
    const seen = Array.isArray(found) ? found : [], own = use.ds && !seen.some((x) => x.id === use.ds) ? use : undefined;
    const lost = own && Array.isArray(found) ? ' (this key cannot open it now)' : '';
    const newDb = (title: string) => `New database in the page "${title}"`, new_ = c.to.startsWith('page:'), title = t?.title ?? titles.get(c.to) ?? '';
    options(dbSel, c.to, [
      ...(c.to ? [] : [option('', found === 'looking' ? 'Looking for databases…' : found === 'failed' ? 'The databases could not be read' : seen.length || (Array.isArray(pages) && pages.length) ? 'Choose…' : 'No database is shared with this key')]),
      ...(own ? [option('ds:' + own.ds, own.database + lost, !!lost && c.key !== b.key)] : []),
      ...(c.to && !t ? [option(c.to, new_ ? newDb(title) : title)] : []), // chosen before, and looked for again
      ...(c.to && found === 'looking' ? [option('-', 'Looking for databases…', true)] : c.to && found === 'failed' ? [option('-', 'The others could not be read', true)] : []),
      ...(seen.length ? [group('Databases this key can see', ...seen.map((x) => { const o = owner(x.id); return option('ds:' + x.id, (x.id === use.ds ? use.database || x.title : x.title) + (o ? ` (used by ${o.name})` : ''), !!o); }))] : []),
      ...(Array.isArray(pages) && pages.length ? [group('Or make a new one', ...pages.map((x) => option('page:' + x.id, newDb(x.title))))] : pages === 'looking' && found !== 'looking' ? [option('-p', 'Looking for pages…', true)] : pages === 'failed' && found !== 'failed' ? [option('-p', 'The pages could not be read', true)] : []),
    ]);
    // Not during a setup: it is about what the menus show.
    keySel.disabled = dbSel.disabled = addKey.disabled = busy === 'setup';

    waits.hidden = !wait;
    acts.hidden = wait || !c.key;
    const to = new_ ? 'a new database' : `"${title}"`;
    waitText.replaceChildren(el('b', {}, c.to ? 'Not applied yet.' : found === 'looking' ? 'One moment.' : 'Now choose a database.'), ' ',
      b.to ? `Until you apply it, the list goes on with "${use.database}" and the key "${keyName(b.key)}".` : 'Until you connect it, the list is only on this computer.');
    put(apply, busy === 'setup' ? 'Setting up the database…' : !c.to ? 'Connect' : c.to === b.to ? `Use the key "${keyName(c.key)}"` : b.to ? `Change to ${to}` : `Connect to ${to}`);
    // With another key the database in use counts only once that key was seen to open it.
    apply.disabled = !!busy || !t || (!new_ && c.key !== b.key && !free(c.to));
    put(keep, b.to ? 'Keep it as it was' : 'Cancel');
    // The first list after it was stopped: the key stays on it, so that the reason stays on the screen.
    keep.hidden = stopped() && c.key === b.key && busy !== 'setup';
    put(sync, busy === 'sync' ? 'Syncing…' : 'Sync now');
    sync.disabled = repair.disabled = !!busy;
    repair.hidden = !page.info.get(id)?.lacking;
  }

  // ---- Remove from this computer
  const removeBtn = button('ghost erase flush', 'remove-list', 'Remove from this computer', (e) => { if (e.detail < 2) askRemove().catch((e) => put(removeMsg, explain(e))); });
  const slot = el('div'), removeMsg = message('remove-msg');
  /** first: said before the numbers, when they have changed since the question was asked. */
  async function askRemove(first?: string) {
    put(removeMsg, '');
    const told = await whatGoes(id), database = await databaseOf(id), key = await keyNameOf(id), named = use.list.name;
    const at = database ? ` "${database}"` : '';
    const text = [
      ...(first ? [first] : []),
      told.items ? `${many(told.items, 'item')} ${told.items === 1 ? 'goes' : 'go'} from this computer${told.shared ? '.' : ' for good.'}` : 'The list has no items on this computer.',
      ...(told.shared ? [`The Notion database${at} stays as it is, and so do the lists of everyone who shares it.${key ? ` The key "${key}" stays under Notion keys.` : ''}`]
        : database ? [`This list is not connected now. What was sent to the Notion database${at} before stays there. What changed here since is in no other place.`]
        : told.items ? ['This list is only on this computer. No other place has these items.'] : []),
      ...(told.toSort ? [`${many(told.toSort, 'purchase')} still ${told.toSort === 1 ? 'waits' : 'wait'} to be sorted. ${told.toSort === 1 ? 'It is' : 'They are'} only on this computer and ${told.toSort === 1 ? 'goes' : 'go'} too.`] : []),
      ...(told.waiting ? [`${many(told.waiting, 'change')} ${told.waiting === 1 ? 'is' : 'are'} not in Notion yet and would be lost. To send ${told.waiting === 1 ? 'it' : 'them'}, keep the list and click Sync now.`] : []),
    ];
    const save = button('secondary', 'remove-export', 'Export first', async () => {
      try {
        const items = await dbOf(id).items.toArray();
        downloadText(exportName(named, 'json'), toJSON(items), 'application/json');
        put(removeMsg, `Exported ${many(items.length, 'item')}. The file can be imported on any list.`);
      } catch (e) { put(removeMsg, explain(e)); }
    });
    removeBtn.hidden = true;
    question('remove', `Remove "${named}" from this computer?`, text, 'Keep the list', 'Remove from this computer', (yes) => {
      removeBtn.hidden = false;
      if (yes) remove(told); else { put(removeMsg, ''); removeBtn.focus(); }
    }, { danger: true, extra: told.items ? [save] : [] }).show((box) => slot.replaceChildren(box));
  }
  async function remove(told: Awaited<ReturnType<typeof whatGoes>>) {
    const named = use.list.name;
    removeBtn.disabled = true;
    put(removeMsg, 'Removing…');
    try {
      if (await workerIsOld()) throw new Error('OpenCart was updated and must be restarted before a list can be removed.');
      api.removing = true;
      const r = await browser.runtime.sendMessage({ type: 'remove-list', list: id, told } satisfies Message).catch((e) => ({ error: String(e) }));
      if (!(await getList(id))) return gone(named); // also when the answer was lost
      if (r?.error) throw new Error(r.error);
      await askRemove('The list changed after the question. Look at it again.');
    } catch (e) { put(removeMsg, explain(e)); }
    api.removing = removeBtn.disabled = false;
  }

  // ---- The card
  const about = el('div', { class: 'part' }, ...name.els, colors.el);
  const share = el('div', { class: 'part' }, heading, lead, keyLabel, keyLine, firstKey, form.el, db, trouble, waits, acts, msg);
  const end = el('div', { class: 'part' }, ...(id === MAIN ? [el('p', { class: 'help' }, 'The first list always stays on this computer.')] : [slot, removeBtn, removeMsg]));
  const body = el('div', { id: 'list-body-' + id, class: 'body' }, about, share, end);
  const fold = folding(row, pen, body, (open) => {
    if (open) {
      if (!trouble.hasChildNodes()) trouble.append(mountSync({ list: id, read: false }).el);
      draw();
      return void lookNow();
    }
    if (!form.el.hidden) form.close();
    name.tell('');
    slot.replaceChildren();
    removeBtn.hidden = false;
    put(removeMsg, '');
    if (!busy) tell('');
    draw();
  });

  function draw() {
    const { list } = use, several = page.lists.length > 1, info = page.info.get(id);
    line.draw(list, busy && info ? { ...info, state: asking ? 'Waits for your answer' : busy === 'sync' ? 'Syncing…' : 'Setting up…', bad: false } : info);
    where.replaceChildren(...(pick && !fold.open ? [el('span', { class: 'mark' }, 'A choice is not applied yet')] : use.ds ? [`Database ${use.database}, key ${keyName(use.key ?? '')}`] : []));
    pen.setAttribute('aria-label', 'Settings of ' + list.name);
    name.draw(list.name);
    colors.draw(list.color);
    colors.el.hidden = !several; // with one list its colour shows nowhere
    end.hidden = !several;
    drawNotion();
  }
  const api = {
    el: el('li', { class: 'card', 'data-testid': 'list-card', 'data-list': id }, row, body),
    removing: false,
    open: () => fold.set(true),
    focus: () => pen.focus(),
    get isOpen() { return fold.open; },
    tell,
    draw(now: Page, again: () => Promise<void>) {
      page = now;
      refresh = again;
      use = now.lists.find((l) => l.list.id === id) ?? use;
      // A sync can have read a newer name since the menu was filled. It must also stay when the list goes on to another database.
      if (Array.isArray(found)) found = found.map((t) => (t.id === use.ds && use.database ? { ...t, title: use.database } : t));
      if (pick && !now.keys.some((k) => k.id === pick!.key)) { pick = undefined; pickKey(undefined); tell('The key that was chosen here was removed. Nothing else was changed.'); }
      settle();
      draw();
    },
  };
  return api;
}
