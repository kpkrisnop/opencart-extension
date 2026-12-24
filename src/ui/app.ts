import './base.css';
import './app.css';
import { liveQuery } from 'dexie';
import { dbOf } from '../lib/db';
import { alsoOn, importItems } from '../lib/import';
import { downloadText, exportName, toCSV, toJSON } from '../lib/export';
import { getList, known, locked, setCurrentList, type List, type ListId } from '../lib/lists';
import { send, type Message } from '../lib/messages';
import { hasLink } from '../lib/open-tabs';
import { STATUSES, type Item, type Status } from '../lib/schema';
import { variantText } from '../lib/variants';
import { mountSync, removeItems } from './sync';
import { choiceKey } from '../lib/choices';
import { chip, followColors } from './chips';
import { historyTip } from './history';
import { icon } from './icons';
import { priceLabel } from './label';
import { followLists, goneBox, listQuery, mountSwitcher, wear } from './lists';
import { movedText, offerUndo, question, takeBack, transfer } from './move';
import { picker } from './picker';
import { counts, day, emptyFilters, facets, filterExceptStatus, filterItems, money, priceChange, readSort, siteName, SORTS, STATUS_LABEL, toBuy, totals, withTag, writeSort, type Filters, type Sort, type StatusFilter } from './logic';

type Kids = (Node | string | null | undefined | false)[];
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, any> = {}, ...kids: Kids): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) (el as any)[k.toLowerCase()] = v;
    else if (k === 'value' || k === 'checked' || k === 'indeterminate') (el as any)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...(kids.filter((x) => x !== null && x !== undefined && x !== false) as (Node | string)[]));
  return el;
}
const ago = (iso: string) => {
  const d = (Date.now() - Date.parse(iso)) / 86400000;
  return d < 1 ? 'today' : d < 2 ? 'yesterday' : d < 30 ? `${Math.floor(d)} days ago` : day(iso);
};

type View = 'list' | 'gallery';
// On this computer only. localStorage, because it is there before the first drawing.
const VIEW_KEY = 'opencart-view', SORT_KEY = 'opencart-sort';

/** One list for as long as the page is open. */
export function mountApp(root: HTMLElement, opts: { compact: boolean; list: ListId }) {
  const { list: listId } = opts, db = dbOf(listId);
  followColors(listId);
  let items: Item[] = [], loaded = false;
  /** This list, as it is called now. */
  let me: List | undefined, several = false;
  const f: Filters = emptyFilters();
  const selected = new Set<string>();
  let expanded: string | null = null;
  // The side panel is too narrow for cards: always a list there.
  let view: View = !opts.compact && localStorage.getItem(VIEW_KEY) === 'gallery' ? 'gallery' : 'list';
  let sort = readSort(localStorage.getItem(SORT_KEY));
  let confirmDelete = false;
  const notice = h('p', { class: 'notice', role: 'status', 'aria-live': 'polite', 'data-testid': 'notice' });

  /** Returns how many items were changed, or null when the write failed (already shown to the user). */
  async function update(ids: string[], fn: (it: Item) => Item): Promise<number | null> {
    const now = new Date().toISOString();
    try {
      // One transaction, so a save from the popup at the same moment is not overwritten.
      const n = await db.transaction('rw', db.items, async () => {
        const changed = (await db.items.bulkGet(ids)).filter((x): x is Item => !!x).map((it) => ({ ...fn(it), updatedAt: now }));
        await db.items.bulkPut(changed);
        return changed.length;
      });
      send({ type: 'sync', list: listId, ids }).catch(() => {});
      return n;
    } catch (e) {
      shown.clear();
      render(); // controls show the stored values again
      flash('Could not save: ' + e);
      return null;
    }
  }
  /** Make the children these, without moving a node that is already in place: a field with focus, an open menu and typed text stay as they are. */
  function swap(box: HTMLElement, ...kids: Node[]) {
    const active = document.activeElement as HTMLElement | null;
    const keep = new Set<Node>(kids);
    for (const c of [...box.childNodes]) if (!keep.has(c)) c.remove();
    kids.forEach((k, i) => { if (box.childNodes[i] !== k) box.insertBefore(k, box.childNodes[i] ?? null); });
    if (active && active !== document.activeElement && box.contains(active)) active.focus({ preventScroll: true });
  }
  // Rows as they are on the page. One that would look the same stays: another person's change must not close a menu or take the focus here.
  const shown = new Map<string, { as: string; el: HTMLElement }>();
  const tip = historyTip((id) => { const el = shown.get(id)?.el, item = items.find((i) => i.id === id); return el && item ? { cell: el.querySelector<HTMLElement>('.hist'), item } : null; });
  // Kept across renders: the list is rebuilt on every database change, and typed text must survive that.
  const drafts = new Map<string, { el: HTMLElement; dirty: () => boolean }>();
  const tagIn = picker({ kind: 'tags', multi: true, create: true, label: 'Tag for selected', testid: 'bulk-tag', placeholder: 'tag', options: () => facets(items).tags });
  /** A short answer to a click, over the page, so the lines do not jump. A result that has to be read stays in the page instead (Import). */
  const flash = (msg: string) => { notice.classList.add('toast'); notice.textContent = msg; setTimeout(() => { if (notice.textContent === msg) notice.textContent = ''; }, 4000); };
  const tell = (msg: string) => { notice.classList.remove('toast'); notice.textContent = msg; };

  // ---- static chrome
  const search = h('input', { type: 'search', placeholder: 'Search', title: 'Name, variant, notes, link, tag or project', 'aria-label': 'Search', class: 'field', 'data-testid': 'search', oninput: (e: Event) => { f.q = (e.target as HTMLInputElement).value; render(); } });
  const siteSel = h('select', { class: 'field', 'aria-label': 'Shop', 'data-testid': 'filter-site', onchange: (e: Event) => { f.site = (e.target as HTMLSelectElement).value; render(); } });
  // Filters choose among the names in use, with no "Create".
  const filterPick = (key: 'tag' | 'project') => picker({ kind: key === 'tag' ? 'tags' : 'projects', multi: false, create: false, label: key === 'tag' ? 'Tag' : 'Project', testid: 'filter-' + key,
    placeholder: key === 'tag' ? 'All tags' : 'All projects', options: () => facets(items)[key === 'tag' ? 'tags' : 'projects'], onChange: (v) => { f[key] = v[0] ?? ''; render(); } });
  const tagSel = filterPick('tag'), projSel = filterPick('project');
  const tabs = (['all', ...STATUSES] as StatusFilter[]).map((s) => ({ s, n: h('b', {}, '') })).map(({ s, n }) => ({ s, n,
    el: h('button', { class: 'tab', role: 'radio', 'data-testid': 'count-' + s, onclick: () => { f.status = s; render(); } }, STATUS_LABEL[s] + ' ', n) }));
  const countsBox = h('div', { class: 'tabs', role: 'radiogroup', 'aria-label': 'Status' }, ...tabs.map((t) => t.el));
  const finding = h('p', { class: 'finding', 'data-testid': 'finding' });
  const openBtn = h('button', { class: 'btn primary', 'data-testid': 'open-selected', onclick: () => {
    const ids = [...selected];
    send({ type: 'open-items', list: listId, ids }).catch(() => {});
    const n = items.filter((i) => selected.has(i.id) && hasLink(i)).length;
    flash(`Opening ${n} tab${n === 1 ? '' : 's'} with the saved variant and qty shown on each.${n < ids.length ? ` ${ids.length - n} without a link.` : ''}`);
  } });
  const exportSel = h('select', { class: 'btn', 'aria-label': 'Export', 'data-testid': 'export', onchange: (e: Event) => {
    const t = e.target as HTMLSelectElement;
    const rows = selected.size ? items.filter((i) => selected.has(i.id)) : filterItems(items, f, sort);
    if (t.value === 'csv') downloadText(exportName(several && me?.name, 'csv'), toCSV(rows), 'text/csv;charset=utf-8');
    if (t.value === 'json') downloadText(exportName(several && me?.name, 'json'), toJSON(rows), 'application/json');
    if (t.value) flash(`Exported ${rows.length} item${rows.length === 1 ? '' : 's'}.`);
    t.value = '';
  } }, h('option', { value: '' }, 'Export'), h('option', { value: 'csv' }, 'CSV'), h('option', { value: 'json' }, 'JSON'));
  const importFile = h('input', { type: 'file', accept: '.json,application/json', hidden: true, 'data-testid': 'import-file', onchange: async () => {
    const file = importFile.files?.[0];
    importFile.value = ''; // the same file can be picked again
    if (!file) return;
    try {
      const text = await file.text(), also = await alsoOn(text, listId);
      if (also.count && !(await askImport(also))) return tell('Nothing was imported.');
      const r = await locked('items', async () => { await known(listId); return importItems(text, db); });
      if (r.changed.length) send({ type: 'sync', list: listId, ids: r.changed }).catch(() => {});
      const bad = r.rejected.slice(0, 5).map((x) => `row ${x.row}${x.name ? ` (${x.name})` : ''}, ${x.why}`).join('; ');
      tell(`Import: ${r.added} added, ${r.updated} updated, ${r.unchanged} unchanged, ${r.rejected.length} rejected.${bad ? ` Rejected: ${bad}${r.rejected.length > 5 ? '; and more' : ''}.` : ''}`);
    } catch (e) { tell('Could not import: ' + ((e as Error).message ?? e)); }
  } });
  const importBtn = h('button', { class: 'btn', 'data-testid': 'import', title: 'Add the items of a JSON export', onclick: () => importFile.click() }, 'Import');
  /** Questions about the click before stand here, one at a time. */
  const asked = h('div', { class: 'asked' });
  const askImport = ({ count: n, on, here }: Awaited<ReturnType<typeof alsoOn>>) => new Promise<boolean>((done) => {
    const where = [...on.map((name) => `"${name}"`), ...(here ? ['this list'] : [])].join(' and ');
    tell('');
    question('import-question', `Already on ${where}: ${n} ${n === 1 ? 'item' : 'items'} of this file`, [
      ...(on.length ? ['If you import the file here too, the lists hold them separately: a change on one does not change the other.'] : []),
      ...(here ? [`${here === 1 ? '1 product is' : `${here} products are`} on this list already, for example because of a move or a copy, and would be here twice.`] : []),
    ], 'Do not import', 'Import here too', done).show((box) => asked.replaceChildren(box));
  });
  const bulk = h('div', { class: 'bulk', 'data-testid': 'bulk' });
  const list = h('div', { class: 'list', tabindex: -1, 'data-testid': 'list' });
  const viewBtn = (v: View, label: string, sign: 'list' | 'grid') => h('button', { class: 'view-btn', 'aria-label': label, title: label, 'aria-pressed': String(view === v), 'data-testid': 'view-' + v, onclick: () => {
    view = v;
    localStorage.setItem(VIEW_KEY, v);
    for (const b of viewSwitch.children) b.setAttribute('aria-pressed', String((b as HTMLElement).dataset.testid === 'view-' + v));
    render();
  } }, icon(sign));
  const viewSwitch = h('div', { class: 'views', role: 'group', 'aria-label': 'View' }, viewBtn('list', 'List', 'list'), viewBtn('gallery', 'Gallery', 'grid'));
  const sync = mountSync({ list: listId, read: true });

  const page = (path: string) => browser.runtime.getURL(path as any);
  const toTab = h('a', { href: page('/list.html'), class: 'btn icon', 'aria-label': 'Open the list in a tab', title: 'Open the list in a tab', target: '_blank' }, icon('open'));
  const toSettings = h('a', { href: page('/options.html'), class: 'btn icon', 'aria-label': 'Settings', title: 'Settings', target: '_blank' }, icon('gear'));
  const actions = h('nav', { class: 'actions', 'aria-label': 'OpenCart' },
    opts.compact
      ? toTab
      : h('button', { class: 'btn icon', 'aria-label': 'Open in side panel', title: 'Open in side panel', onclick: async () => {
        // The panel opens on the list used last, and that is this one.
        const [w] = await Promise.all([browser.windows.getCurrent(), setCurrentList(listId).catch(() => {})]);
        const opened = (browser as any).sidePanel?.open({ windowId: w.id });
        // One that is open already stays on its list until it is told.
        browser.runtime.sendMessage({ type: 'show-list', list: listId, window: w.id } satisfies Message).catch(() => {});
        await opened.catch(() => flash('Open the side panel from the Chrome side panel menu.'));
      } }, icon('panel')),
    importBtn, importFile, exportSel, toSettings);

  // ---- which list this is
  const menuSettings = h('a', { href: page('/options.html'), target: '_blank' }, 'Settings');
  const switcher = mountSwitcher({
    label: (name) => 'List: ' + name,
    href: (id) => page('/list.html') + listQuery(id),
    foot: [h('a', { href: page('/options.html') + '#add-list', target: '_blank', 'data-testid': 'menu-add-list' }, '+ Add a list'), menuSettings],
    pick: (to) => { const open = unsaved(); if (open.length) askToLeave(open, to); else leave(to); },
  });
  /** The page starts anew with the other list, so nothing of this one can stay behind. */
  const leave = (to: List) => location.assign(listQuery(to.id));
  /** Items with edits that were not saved. One that was deleted meanwhile cannot be saved any more. */
  const unsaved = () => items.filter((it) => drafts.get(it.id)?.dirty());
  function askToLeave(open: Item[], to: List) {
    if (document.querySelector('.ask-leave')) return; // the side panel can be told again while it asks
    const box = h('dialog', { class: 'ask-leave', 'aria-labelledby': 'leave-title', 'data-testid': 'unsaved', onclose: () => box.remove() },
      h('h2', { id: 'leave-title' }, 'Your changes are not saved'),
      h('p', {}, `You changed ${open.length === 1 ? `"${open[0]!.name}"` : `${open.length} items`} on this list. If you switch to "${to.name}" now, these changes are lost.`),
      h('div', { class: 'line' },
        h('button', { class: 'btn primary', autofocus: true, 'data-testid': 'unsaved-stay', onclick: () => box.close() }, 'Stay here'),
        h('button', { class: 'btn secondary', 'data-testid': 'unsaved-leave', onclick: () => leave(to) }, 'Switch without saving')));
    document.body.append(box);
    box.showModal();
  }
  const editing = (ids: string[]) => unsaved().find((it) => ids.includes(it.id))?.name;
  browser.runtime.onMessage.addListener((m: Message, _sender, reply) => {
    const open = m.type === 'unsaved' && m.list === listId && editing(m.ids);
    if (open) reply(open); // else no answer: another page may have one
    if (m.type === 'show-list' && opts.compact && m.list !== listId) Promise.all([browser.windows.getCurrent(), getList(m.list)]).then(([w, to]) => {
      if (!to || (m.window !== undefined && w.id !== m.window)) return;
      const open = unsaved();
      if (open.length) askToLeave(open, to); else leave(to);
    }).catch(() => {});
  });
  const mover = mountSwitcher({ other: 'Move to…', label: () => 'Move to…', keep: (name) => `Keep a copy in ${name}`, pick: (to, copy) => moveTo(to, [...selected], copy) });
  let moving = false;
  async function moveTo(to: List, ids: string[], copy: boolean) {
    const from = me!, open = editing(ids);
    if (moving) return;
    if (open) return flash(`Save or cancel your changes to "${open}" first.`);
    moving = true;
    asked.replaceChildren();
    tell(`${copy ? 'Copying' : 'Moving'} ${ids.length} to ${to.name}…`);
    try {
      const r = await transfer(from, to, ids, { copy, unsaved: () => editing(ids) }), left = !!r.left.length;
      tell('');
      if (r.open) return tell(`Save or cancel your changes to "${r.open}" first. Nothing was ${copy ? 'copied' : 'moved'}.`);
      if (copy) selected.clear();
      else for (const id of ids) if (!r.left.some((it) => it.id === id)) selected.delete(id);
      render();
      if (r.late) { const { text, ended } = r.late; tell(text); ended.then(() => { if (notice.textContent === text) tell(''); }); }
      else if (r.done.length && r.by) sayWithUndo(movedText(r, to, copy), left, () => undo(from, to, r.by, copy));
      else if (left) tell(movedText(r, to, copy));
      else if (r.done.length) flash(movedText(r, to, copy));
      else flash('Nothing was moved: these items are no longer on this list.');
    } catch (e) { tell('Could not finish: ' + ((e as Error).message ?? e) + ' Nothing is lost. Try again.'); } finally { moving = false; keepPlace(); }
  }
  /** The button that was clicked is gone. The focus goes to the lines, right behind the message, unless it is somewhere else by now. */
  function keepPlace() { if (document.activeElement === document.body) list.focus({ preventScroll: true }); }
  /** stay: the text has to be read, so it stays in the page when Undo goes. */
  function sayWithUndo(text: string, stay: boolean, undo: () => void) {
    notice.classList.toggle('toast', !stay);
    offerUndo(notice, text, undo, () => tell(stay ? text : ''));
  }
  async function undo(from: List, to: List, by: string, copy: boolean) {
    if (moving) return;
    moving = true;
    tell('Undoing…');
    const r = await takeBack(from, to, by, copy);
    moving = false;
    if (r.again) sayWithUndo(r.text, true, () => undo(from, to, by, copy));
    else if (r.stay) tell(r.text);
    else flash(r.text);
    keepPlace();
    r.ended?.then(() => { if (notice.textContent === r.text) tell(''); });
  }
  /** With one list the page looks as if there were no others. */
  function showLists(lists: List[]) {
    const now = lists.find((l) => l.id === listId);
    if (me && !now) { document.title = 'OpenCart'; root.replaceChildren(goneBox(me.name, lists[0]!, location.pathname)); return; }
    me = now;
    if (!me) return;
    const many = several = lists.length > 1, first = many && !shell.classList.contains('many');
    wear(me);
    shell.classList.toggle('many', many);
    switcher.set(lists, me);
    switcher.show(many);
    mover.set(lists, me);
    mover.show(many);
    title.textContent = many ? 'Shopping list: ' + me.name : 'Shopping list';
    if (!opts.compact) document.title = many ? `${me.name} · OpenCart` : 'OpenCart · Shopping list';
    const q = many ? listQuery(listId) : '';
    toTab.href = page('/list.html') + q;
    toSettings.href = menuSettings.href = page('/options.html') + q;
    if (!first) return;
    // In the address, so that a reload shows this list again, whatever another tab shows.
    history.replaceState(history.state, '', q);
    // A tab that was opened behind another one counts once someone looks at it.
    const seen = () => { if (document.visibilityState !== 'visible') return; document.removeEventListener('visibilitychange', seen); setCurrentList(listId).catch(() => {}); };
    document.addEventListener('visibilitychange', seen);
    seen();
  }
  const tools = h('div', { class: 'tools' }, h('label', { class: 'search' }, icon('search'), search), h('div', { class: 'filters' }, tagSel.el, projSel.el, siteSel), !opts.compact && viewSwitch, openBtn);
  const title = h('h1', { class: 'vh' }, 'Shopping list');
  const shell = h('div', { class: 'shell' + (opts.compact ? ' compact' : '') },
    h('header', { class: 'bar' }, h('span', { class: 'brand' }, 'OpenCart'), switcher.el, countsBox, finding, actions),
    h('main', {}, title, tools, sync.el, bulk, asked, notice, list));
  root.replaceChildren(shell);
  followLists(showLists);

  // ---- dynamic parts
  function fillSelect(s: HTMLSelectElement, all: string, values: string[], current: string, label = (v: string) => v) {
    s.replaceChildren(h('option', { value: '' }, all), ...values.map((v) => h('option', { value: v, selected: v === current }, label(v))));
    s.value = values.includes(current) ? current : '';
  }

  function render() {
    const fc = facets(items);
    // The last item with this value is gone: the box would say "All" while the filter still hides everything.
    const has = (names: string[], v: string) => names.some((n) => choiceKey(n) === choiceKey(v));
    if (!has(fc.tags, f.tag)) f.tag = '';
    if (!has(fc.projects, f.project)) f.project = '';
    if (!fc.sites.includes(f.site)) f.site = '';
    tagSel.set(f.tag ? [f.tag] : []); tagSel.refresh();
    projSel.set(f.project ? [f.project] : []); projSel.refresh();
    fillSelect(siteSel, 'All shops', fc.sites, f.site, siteName);

    const base = filterExceptStatus(items, f);
    const c = counts(base);
    for (const t of tabs) {
      t.n.textContent = String(c[t.s]);
      t.el.classList.toggle('on', f.status === t.s);
      t.el.setAttribute('aria-checked', String(f.status === t.s));
    }

    const cart = items.filter((i) => i.status === 'in-cart');
    const cheaper = items.filter((i) => toBuy(i) && (priceChange(i)?.diff ?? 0) < 0);
    const t = Object.entries(totals(cart)).map(([cur, v]) => money(v, cur || null)).join(' + ');
    const noPrice = cart.filter((i) => i.price === null).length;
    // The cart has no number of its own here: it is on the tab.
    finding.replaceChildren(...(cart.length ? [h('span', {}, 'In cart ', h('b', {}, [t, noPrice ? `${noPrice} without a price` : ''].filter(Boolean).join(', ')))] : []),
      ...(cheaper.length ? [h('span', {}, `${cheaper.length} cheaper than when you saved`)] : []));
    shell.classList.toggle('bare', !items.length);

    const rows = filterItems(items, f, sort);
    // Bulk actions only ever touch rows the user can see: drop selections hidden by a filter.
    const visible = new Set(rows.map((r) => r.id));
    for (const id of [...selected]) if (!visible.has(id)) selected.delete(id);
    openBtn.textContent = selected.size ? `Open ${selected.size} in tabs` : 'Open in tabs';
    openBtn.disabled = !selected.size;
    renderBulk(rows);
    tip.during(() => renderList(rows));
  }

  // Built once, so the focus stays on it. It gives way to the bulk actions: a selection is for doing something with it.
  const sortBy = h('select', { class: 'btn ghost', 'aria-label': 'Sort by', 'data-testid': 'sort-by', onchange: () => { const by = sortBy.value as Sort['by']; setSort({ by, down: SORTS[by].down }); } },
    ...Object.entries(SORTS).map(([by, s]) => h('option', { value: by }, s.label)));
  const sortWay = h('button', { class: 'btn ghost', 'data-testid': 'sort-way', title: 'Turn the order around', onclick: () => setSort({ ...sort, down: !sort.down }) });
  const sorter = h('div', { class: 'sorter', role: 'group', 'aria-label': 'Order' }, sortBy, sortWay);
  const showSort = () => { sortBy.value = sort.by; sortWay.textContent = SORTS[sort.by].ways[Number(sort.down)]!; };
  function setSort(next: Sort) { sort = next; localStorage.setItem(SORT_KEY, writeSort(sort)); showSort(); render(); }
  showSort();

  // Built once and never moved: the menu, typed text and focus of the tag field survive every rebuild of the bar.
  let bulkIds: string[] = [];
  const doTag = async (add: boolean) => {
    const tags = tagIn.get();
    if (!tags.length) { tagIn.input.focus(); return; }
    const n = await update(bulkIds, (it) => tags.reduce((x, tag) => withTag(x, tag, add), it));
    if (n === null) return;
    tagIn.clear();
    flash(`${add ? 'Tagged' : 'Untagged'} ${n} with "${tags.join(', ')}".`);
  };
  const tagGroup = h('span', { class: 'group' }, tagIn.el,
    h('button', { class: 'btn secondary', 'data-testid': 'bulk-add-tag', onclick: () => doTag(true) }, 'Add tag'),
    h('button', { class: 'btn ghost', 'data-testid': 'bulk-remove-tag', onclick: () => doTag(false) }, 'Remove'));

  const SAFE = '[data-testid="cancel-delete"], [data-testid="delete"]';
  const ask = (open: boolean) => { confirmDelete = open; render(); };
  function renderBulk(rows: Item[]) {
    const visibleSel = rows.filter((r) => selected.has(r.id)).length;
    const all = h('input', { type: 'checkbox', 'aria-label': 'Select all shown', 'data-testid': 'select-all', checked: rows.length > 0 && visibleSel === rows.length, indeterminate: visibleSel > 0 && visibleSel < rows.length,
      onchange: (e: Event) => { const on = (e.target as HTMLInputElement).checked; rows.forEach((r) => (on ? selected.add(r.id) : selected.delete(r.id))); render(); } });
    if (!selected.size) {
      confirmDelete = false;
      tagIn.clear();
      swap(bulk, h('label', { class: 'selall' }, all, `${rows.length} shown`), sorter);
      return;
    }
    const ids = [...selected];
    bulkIds = ids;
    tagIn.refresh();
    const status = h('select', { class: 'btn secondary', 'aria-label': 'Set status of selected', 'data-testid': 'bulk-status', onchange: async (e: Event) => {
      const v = (e.target as HTMLSelectElement).value as Status;
      if (!v) return;
      const n = await update(ids, (it) => ({ ...it, status: v }));
      if (n !== null) flash(`Marked ${n} as ${STATUS_LABEL[v].toLowerCase()}.`);
    } }, h('option', { value: '' }, 'Set status'), ...STATUSES.map((s) => h('option', { value: s }, STATUS_LABEL[s])));
    const clear = h('button', { class: 'btn ghost', 'data-testid': 'bulk-clear', onclick: () => { selected.clear(); render(); } }, 'Clear');
    const del = confirmDelete
      ? h('div', { class: 'confirm', role: 'alert', onkeydown: (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); ask(false); } } }, h('p', {}, h('b', {}, `Delete ${ids.length} item${ids.length === 1 ? '' : 's'}? `), sync.connected()
          ? ids.length === 1 ? 'It goes to the trash in Notion and disappears from everyone\'s list.' : 'They go to the trash in Notion and disappear from everyone\'s list.'
          : ids.length === 1 ? 'It is only on this computer.' : 'They are only on this computer.'),
          h('button', { class: 'btn danger', 'data-testid': 'confirm-delete', onclick: async () => {
            let r;
            try { r = await removeItems(listId, ids); } catch (e) { flash('Could not delete: ' + e); return; }
            selected.clear(); confirmDelete = false;
            render();
            const text = `Deleted ${r.n}.`, { by } = r;
            if (by) sayWithUndo(text, false, () => undo(me!, me!, by, false)); else flash(text);
            keepPlace();
          } }, 'Delete'),
          h('button', { class: 'btn secondary', 'data-testid': 'cancel-delete', onclick: () => ask(false) }, 'Cancel'))
      : h('button', { class: 'btn ghost erase', 'data-testid': 'delete', onclick: () => ask(true) }, 'Delete');
    const at = document.activeElement as HTMLElement, inside = bulk.contains(at);
    swap(bulk,
      h('label', { class: 'selall' }, all, h('span', { 'data-testid': 'selected-count' }, `${ids.length} selected`)),
      tagGroup,
      // Not beside the question: the second click of a double click on Delete would land on it.
      status, mover.el, del, ...(confirmDelete ? [] : [clear]));
    // These buttons are made anew each time. The focus goes to the same one, or to the safe side of the question, or back to where it was asked.
    if (inside && !at.isConnected) (bulk.querySelector<HTMLElement>(`[data-testid="${at.dataset.testid}"]`) ?? bulk.querySelector<HTMLElement>(SAFE))?.focus({ preventScroll: true });
  }

  function picture(it: Item) {
    const none = () => h('span', { class: 'noimg' }, icon('noimg'));
    if (!it.images[0]) return none();
    const img = h('img', { alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', src: it.images[0], onerror: () => img.replaceWith(none()) });
    return img;
  }

  function statusSelect(it: Item) {
    return h('span', { class: 'st s-' + it.status }, icon(it.status), h('select', { class: 'status', 'aria-label': 'Status of ' + it.name, 'data-testid': 'row-status',
      onchange: async (e: Event) => { const v = (e.target as HTMLSelectElement).value as Status; await update([it.id], (x) => ({ ...x, status: v })); } },
      ...STATUSES.map((s) => h('option', { value: s, selected: s === it.status }, STATUS_LABEL[s]))));
  }

  function editor(it: Item) {
    const open = drafts.get(it.id);
    if (open && (open.dirty() || open.el.contains(document.activeElement))) return open.el;
    const tags = picker({ kind: 'tags', multi: true, create: true, label: 'Tags', caption: 'Tags', testid: 'edit-tags', placeholder: 'add a tag', value: it.tags, options: () => facets(items).tags });
    const project = picker({ kind: 'projects', multi: false, create: true, label: 'Project', caption: 'Project', testid: 'edit-project', placeholder: 'no project', value: it.project ? [it.project] : [], options: () => facets(items).projects });
    const notes = h('textarea', { class: 'field', rows: 2, 'aria-label': 'Notes', 'data-testid': 'edit-notes' }, it.notes);
    const qty = h('input', { class: 'field', type: 'number', min: 1, required: true, value: it.qty, 'aria-label': 'Quantity', 'data-testid': 'edit-qty' });
    // What each field holds now, as text. A tag or project typed and not yet confirmed counts.
    const read = { tags: () => tags.get().join('\n'), project: () => project.get().join(''), notes: () => notes.value, qty: () => qty.value };
    const before = { tags: read.tags(), project: read.project(), notes: read.notes(), qty: read.qty() };
    const changed = (k: keyof typeof read) => read[k]() !== before[k];
    const el = h('div', { class: 'editor', role: 'group', 'aria-label': 'Edit ' + it.name, 'data-testid': 'editor' },
      tags.el, project.el, h('label', { class: 'qty' }, h('span', {}, 'Quantity'), qty),
      h('label', { class: 'wide' }, h('span', {}, 'Notes'), notes),
      h('div', { class: 'editor-actions' },
        h('button', { class: 'btn primary', 'data-testid': 'edit-save', onclick: async () => {
          if (changed('qty') && !qty.reportValidity()) return;
          // Only what was edited here: the item may have been saved again from a shop page meanwhile.
          const n = await update([it.id], (x) => ({
            ...x,
            ...(changed('tags') && { tags: tags.get() }),
            ...(changed('project') && { project: project.get()[0] ?? null }),
            ...(changed('notes') && { notes: notes.value }),
            ...(changed('qty') && { qty: Number(qty.value) }),
          }));
          if (n === null) return;
          drafts.delete(it.id);
          expanded = null; flash(n ? 'Saved.' : 'Not saved: this item was deleted.'); render();
        } }, 'Save'),
        h('button', { class: 'btn ghost', onclick: () => { drafts.delete(it.id); expanded = null; render(); } }, 'Cancel'),
        h('span', { class: 'meta' }, `Saved ${ago(it.createdAt)} from the ${it.capturedFrom} page · ${it.adapterVersion ?? 'manual'}`)));
    drafts.set(it.id, { el, dirty: () => (Object.keys(read) as (keyof typeof read)[]).some(changed) });
    return el;
  }

  // What a line and a card have in common.
  const check = (it: Item) => h('input', { type: 'checkbox', checked: selected.has(it.id), 'aria-label': 'Select ' + it.name, 'data-testid': 'row-check', onchange: (e: Event) => { (e.target as HTMLInputElement).checked ? selected.add(it.id) : selected.delete(it.id); render(); } });
  const nameAndSub = (it: Item) => [
    h('button', { class: 'name', title: it.name, 'data-testid': 'row-name', 'aria-expanded': String(expanded === it.id), onclick: () => { expanded = expanded === it.id ? null : it.id; render(); } }, it.name),
    h('div', { class: 'sub' }, [variantText(it.variants), siteName(it.site), it.seller && it.seller !== siteName(it.site) ? it.seller : null,
      it.originalPrice && it.price !== null && it.originalPrice > it.price ? 'was ' + money(it.originalPrice, it.currency) : null].filter(Boolean).join(' · '))];
  const chips = (it: Item) => h('div', { class: 'tags' }, it.project ? chip('projects', it.project) : null, ...it.tags.map((t) => chip('tags', t)));
  const by = (it: Item) => h('span', { class: 'by', title: it.addedBy ? 'added by ' + it.addedBy : null }, ...(it.addedBy ? [h('small', {}, 'added by '), it.addedBy] : []));
  const qty = (it: Item) => h('span', { class: 'num' }, '×' + it.qty);
  const label = (it: Item) => priceLabel(it, (cell) => tip.bind(cell, it));
  /** The page opens as with any link, but through the worker, which then shows the card with the saved variant and quantity on it. */
  const openShop = (it: Item) => async (e: MouseEvent) => {
    if (e.altKey || e.button > 1) return; // saving the link, and the menu, stay Chrome's
    e.preventDefault();
    const tab = e.button === 1 || e.ctrlKey || e.metaKey;
    const how = tab ? (e.shiftKey ? 'front' : 'behind') : e.shiftKey ? 'window' : 'front';
    const r = await send({ type: 'open-items', list: listId, ids: [it.id], how }).catch((error) => ({ error }));
    if (r?.error) browser.tabs.create({ url: it.url, active: how !== 'behind' }).catch((x) => flash('Could not open: ' + x)); // better without the card than not at all
  };
  const shopLink = (it: Item) => !hasLink(it) ? h('span', {}) : h('a', { class: 'open', href: it.url, target: '_blank', rel: 'noreferrer', 'data-testid': 'row-open', 'aria-label': 'Open ' + it.name + ' in the shop', title: 'Open in the shop', onclick: openShop(it), onauxclick: openShop(it) }, icon('open'));
  const state = (it: Item) => ' r-' + it.status + (selected.has(it.id) ? ' sel' : '') + (expanded === it.id ? ' editing' : '');

  const line = (it: Item) => h('div', { class: 'row' + state(it), role: 'group', 'aria-label': it.name, 'data-testid': 'row', 'data-id': it.id },
    check(it), label(it), h('div', { class: 'product' }, h('span', { class: 'pic' }, picture(it)), h('div', { class: 'about' }, ...nameAndSub(it))), chips(it),
    qty(it), by(it), statusSelect(it), shopLink(it));
  // The product stands on the shelf, and its price label hangs on the shelf's edge.
  const card = (it: Item) => h('div', { class: 'card' + state(it), role: 'group', 'aria-label': it.name, 'data-testid': 'row', 'data-id': it.id },
    h('div', { class: 'pic' }, picture(it), h('label', { class: 'tick' }, check(it))),
    h('div', { class: 'ledge' }, label(it), qty(it)),
    h('div', { class: 'about' }, ...nameAndSub(it)),
    chips(it),
    it.addedBy ? by(it) : null,
    h('div', { class: 'foot' }, statusSelect(it), shopLink(it)));

  function renderList(rows: Item[]) {
    list.classList.remove('gallery'); // the messages below are not cards
    if (!items.length) {
      list.replaceChildren(...(loaded ? [h('div', { class: 'empty' }, h('div', { class: 'blank' }), h('h2', {}, 'Nothing saved yet'), h('p', {}, 'Open a product or a cart in any shop. Then click the OpenCart button next to Chrome\'s address bar.'))] : []));
      return;
    }
    if (!rows.length) {
      list.replaceChildren(h('div', { class: 'empty' }, h('div', { class: 'blank' }), h('h2', {}, 'No items match these filters.'), h('button', { class: 'btn secondary', onclick: () => { Object.assign(f, emptyFilters()); search.value = ''; render(); } }, 'Clear filters')));
      return;
    }
    const gallery = view === 'gallery';
    const focus = document.activeElement as HTMLElement | null, at = focus?.closest<HTMLElement>('[data-id]')?.dataset.id;
    list.classList.toggle('gallery', gallery);
    swap(list, ...rows.flatMap((it) => {
      const as = JSON.stringify([view, it, selected.has(it.id), expanded === it.id]), old = shown.get(it.id);
      const row = old?.as === as ? old.el : gallery ? card(it) : line(it);
      shown.set(it.id, { as, el: row });
      return expanded === it.id ? [row, editor(it)] : [row];
    }));
    // A row that did change: the focus goes to the same control in the new one.
    if (at && !focus!.isConnected) shown.get(at)?.el.querySelector<HTMLElement>(`[data-testid="${focus!.dataset.testid}"]`)?.focus({ preventScroll: true });
  }

  liveQuery(() => db.items.toArray()).subscribe({ next: (v) => { items = v; loaded = true; render(); }, error: (e) => flash('Could not read the list: ' + e) });
  render();
}
