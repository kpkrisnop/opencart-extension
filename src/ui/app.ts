import '@fontsource-variable/geist';
import './app.css';
import { liveQuery } from 'dexie';
import { db } from '../lib/db';
import { importItems } from '../lib/import';
import { downloadText, toCSV, toJSON } from '../lib/export';
import { send } from '../lib/messages';
import { hasLink } from '../lib/open-tabs';
import { STATUSES, type Item, type Status } from '../lib/schema';
import { variantText } from '../lib/variants';
import { mountSync, removeItems } from './sync';
import { choiceKey } from '../lib/choices';
import { chip } from './chips';
import { historyTip } from './history';
import { picker } from './picker';
import { counts, emptyFilters, facets, filterExceptStatus, filterItems, historyPoints, money, priceChange, pricePoints, sparkPoints, STATUS_LABEL, totals, withTag, type Filters, type StatusFilter } from './logic';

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
const svg = (markup: string) => { const t = document.createElement('template'); t.innerHTML = markup.trim(); return t.content.firstElementChild!; };
const ICON = {
  list: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/></svg>',
  gear: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  ext: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  panel: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/></svg>',
  grid: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="4" y="4" width="6.5" height="6.5" rx="1"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1"/></svg>',
  noimg: '<svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M3.5 17.5l5-4.5 3.5 3 4-4 4.5 4"/></svg>',
  // Mark: a cart basket drawn as an open square with two wheels, in ink.
  mark: '<svg viewBox="0 0 28 28" width="28" height="28" aria-hidden="true"><rect width="28" height="28" rx="7" style="fill:var(--accent)"/><path d="M7 9h2l2 8h8l2-6H10.2" fill="none" style="stroke:var(--on-accent)" stroke-width="1.8" stroke-linejoin="round"/><circle cx="12" cy="20.5" r="1.4" style="fill:var(--on-accent)"/><circle cx="18" cy="20.5" r="1.4" style="fill:var(--on-accent)"/></svg>',
};

const SITE_LABEL: Record<string, string> = { 'shopee.co.th': 'Shopee', 'aliexpress.com': 'AliExpress', 'homepro.co.th': 'HomePro', 'thaiwatsadu.com': 'Thaiwatsadu' };
const siteName = (s: string) => SITE_LABEL[s] ?? s;
const ago = (iso: string) => {
  const d = (Date.now() - Date.parse(iso)) / 86400000;
  return d < 1 ? 'today' : d < 2 ? 'yesterday' : d < 30 ? `${Math.floor(d)} days ago` : new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
};

type View = 'list' | 'gallery';
// On this computer only. localStorage, because it is there before the first drawing.
const VIEW_KEY = 'opencart-view';

export function mountApp(root: HTMLElement, opts: { compact: boolean }) {
  let items: Item[] = [];
  const f: Filters = emptyFilters();
  const selected = new Set<string>();
  let expanded: string | null = null;
  // The side panel is too narrow for cards: always a list there.
  let view: View = !opts.compact && localStorage.getItem(VIEW_KEY) === 'gallery' ? 'gallery' : 'list';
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
      send({ type: 'sync', ids }).catch(() => {});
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
  const flash = (msg: string) => { notice.textContent = msg; setTimeout(() => { if (notice.textContent === msg) notice.textContent = ''; }, 4000); };

  // ---- static chrome
  const search = h('input', { type: 'search', placeholder: 'Search name, variant, notes, link', 'aria-label': 'Search', 'data-testid': 'search', oninput: (e: Event) => { f.q = (e.target as HTMLInputElement).value; render(); } });
  const siteSel = h('select', { 'aria-label': 'Shop', 'data-testid': 'filter-site', onchange: (e: Event) => { f.site = (e.target as HTMLSelectElement).value; render(); } });
  // Filters choose among the names in use, with no "Create".
  const filterPick = (key: 'tag' | 'project') => picker({ kind: key === 'tag' ? 'tags' : 'projects', multi: false, create: false, label: key === 'tag' ? 'Tag' : 'Project', testid: 'filter-' + key,
    placeholder: key === 'tag' ? 'All tags' : 'All projects', options: () => facets(items)[key === 'tag' ? 'tags' : 'projects'], onChange: (v) => { f[key] = v[0] ?? ''; render(); } });
  const tagSel = filterPick('tag'), projSel = filterPick('project');
  const countsBox = h('div', { class: 'counts', role: 'radiogroup', 'aria-label': 'Status' });
  const finding = h('p', { class: 'finding', 'data-testid': 'finding' });
  const openBtn = h('button', { class: 'btn primary', 'data-testid': 'open-selected', onclick: () => {
    const ids = [...selected];
    send({ type: 'open-items', ids }).catch(() => {});
    const n = items.filter((i) => selected.has(i.id) && hasLink(i)).length;
    flash(`Opening ${n} tab${n === 1 ? '' : 's'} with the saved variant and qty shown on each.${n < ids.length ? ` ${ids.length - n} without a link.` : ''}`);
  } });
  const exportSel = h('select', { class: 'btn secondary', 'aria-label': 'Export', 'data-testid': 'export', onchange: (e: Event) => {
    const t = e.target as HTMLSelectElement;
    const rows = selected.size ? items.filter((i) => selected.has(i.id)) : filterItems(items, f);
    const stamp = new Date().toISOString().slice(0, 10);
    if (t.value === 'csv') downloadText(`opencart-${stamp}.csv`, toCSV(rows), 'text/csv;charset=utf-8');
    if (t.value === 'json') downloadText(`opencart-${stamp}.json`, toJSON(rows), 'application/json');
    if (t.value) flash(`Exported ${rows.length} item${rows.length === 1 ? '' : 's'}.`);
    t.value = '';
  } }, h('option', { value: '' }, 'Export'), h('option', { value: 'csv' }, 'CSV'), h('option', { value: 'json' }, 'JSON'));
  const importFile = h('input', { type: 'file', accept: '.json,application/json', hidden: true, 'data-testid': 'import-file', onchange: async () => {
    const file = importFile.files?.[0];
    importFile.value = ''; // the same file can be picked again
    if (!file) return;
    try {
      const r = await importItems(await file.text());
      if (r.changed.length) send({ type: 'sync', ids: r.changed }).catch(() => {});
      const bad = r.rejected.slice(0, 5).map((x) => `row ${x.row}${x.name ? ` (${x.name})` : ''}, ${x.why}`).join('; ');
      // Not a flash: this has to be read.
      notice.textContent = `Import: ${r.added} added, ${r.updated} updated, ${r.unchanged} unchanged, ${r.rejected.length} rejected.${bad ? ` Rejected: ${bad}${r.rejected.length > 5 ? '; and more' : ''}.` : ''}`;
    } catch (e) { notice.textContent = 'Could not import: ' + ((e as Error).message ?? e); }
  } });
  const importBtn = h('button', { class: 'btn secondary', 'data-testid': 'import', title: 'Add the items of a JSON export', onclick: () => importFile.click() }, 'Import');
  const bulk = h('div', { class: 'bulk', 'data-testid': 'bulk' });
  const list = h('div', { class: 'list', 'data-testid': 'list' });
  const viewBtn = (v: View, label: string, icon: string) => h('button', { class: 'view-btn', 'aria-label': label, title: label, 'aria-pressed': String(view === v), 'data-testid': 'view-' + v, onclick: () => {
    view = v;
    localStorage.setItem(VIEW_KEY, v);
    for (const b of viewSwitch.children) b.setAttribute('aria-pressed', String((b as HTMLElement).dataset.testid === 'view-' + v));
    render();
  } }, svg(icon));
  const viewSwitch = h('div', { class: 'views', role: 'group', 'aria-label': 'View' }, viewBtn('list', 'List', ICON.list), viewBtn('gallery', 'Gallery', ICON.grid));
  const sync = mountSync({ read: true });

  const rail = h('nav', { class: 'rail', 'aria-label': 'OpenCart' },
    h('span', { class: 'mark', title: 'OpenCart' }, svg(ICON.mark)),
    h('a', { href: browser.runtime.getURL('/list.html' as any), class: 'rail-btn active', 'aria-label': 'Shopping list', 'aria-current': 'page', title: 'Shopping list', target: opts.compact ? '_blank' : null }, svg(ICON.list)),
    !opts.compact && h('button', { class: 'rail-btn', 'aria-label': 'Open in side panel', title: 'Open in side panel', onclick: async () => {
      const w = await browser.windows.getCurrent();
      await (browser as any).sidePanel?.open({ windowId: w.id }).catch(() => flash('Open the side panel from the Chrome side panel menu.'));
    } }, svg(ICON.panel)),
    h('span', { class: 'rail-gap' }),
    h('a', { href: browser.runtime.getURL('/options.html' as any), class: 'rail-btn', 'aria-label': 'Settings and sync', title: 'Settings and sync', target: '_blank' }, svg(ICON.gear)),
  );

  root.replaceChildren(h('div', { class: 'shell' + (opts.compact ? ' compact' : '') }, rail,
    h('main', { class: 'main' },
      h('header', { class: 'titlerow' },
        h('div', {}, h('h1', {}, 'Shopping list'), finding),
        h('div', { class: 'actions' }, importBtn, importFile, exportSel, openBtn)),
      sync.el, countsBox,
      h('div', { class: 'filters' }, search, tagSel.el, projSel.el, siteSel),
      opts.compact ? bulk : h('div', { class: 'listbar' }, bulk, viewSwitch), notice, list)));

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
    countsBox.replaceChildren(...(['all', ...STATUSES] as StatusFilter[]).map((s) =>
      h('button', { class: 'count' + (f.status === s ? ' on' : ''), role: 'radio', 'aria-checked': String(f.status === s), 'data-testid': 'count-' + s,
        onclick: () => { f.status = s; render(); } },
        h('span', { class: 'count-label' }, STATUS_LABEL[s]), h('span', { class: 'count-value' }, String(c[s])))));

    const cart = items.filter((i) => i.status === 'in-cart');
    const cheaper = items.filter((i) => i.status !== 'bought' && i.status !== 'dropped' && (priceChange(i)?.diff ?? 0) < 0);
    const t = Object.entries(totals(cart)).map(([cur, v]) => money(v, cur || null)).join(' + ');
    const noPrice = cart.filter((i) => i.price === null).length;
    finding.textContent = items.length
      ? [cheaper.length ? `${cheaper.length} item${cheaper.length === 1 ? ' is' : 's are'} cheaper than when you saved ${cheaper.length === 1 ? 'it' : 'them'}` : 'No price drops since you saved',
         cart.length ? [`${cart.length} in cart`, t, noPrice ? `${noPrice} without a price` : ''].filter(Boolean).join(', ') : null].filter(Boolean).join(' · ')
      : '';

    const rows = filterItems(items, f);
    // Bulk actions only ever touch rows the user can see: drop selections hidden by a filter.
    const visible = new Set(rows.map((r) => r.id));
    for (const id of [...selected]) if (!visible.has(id)) selected.delete(id);
    openBtn.textContent = selected.size ? `Open ${selected.size} in tabs` : 'Open in tabs';
    openBtn.disabled = !selected.size;
    renderBulk(rows);
    tip.during(() => renderList(rows));
  }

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

  function renderBulk(rows: Item[]) {
    const visibleSel = rows.filter((r) => selected.has(r.id)).length;
    const all = h('input', { type: 'checkbox', 'aria-label': 'Select all shown', 'data-testid': 'select-all', checked: rows.length > 0 && visibleSel === rows.length, indeterminate: visibleSel > 0 && visibleSel < rows.length,
      onchange: (e: Event) => { const on = (e.target as HTMLInputElement).checked; rows.forEach((r) => (on ? selected.add(r.id) : selected.delete(r.id))); render(); } });
    if (!selected.size) {
      confirmDelete = false;
      tagIn.clear();
      swap(bulk, h('label', { class: 'selall' }, all, h('span', {}, `${rows.length} shown`)));
      return;
    }
    const ids = [...selected];
    bulkIds = ids;
    tagIn.refresh();
    const status = h('select', { 'aria-label': 'Set status of selected', 'data-testid': 'bulk-status', onchange: async (e: Event) => {
      const v = (e.target as HTMLSelectElement).value as Status;
      if (!v) return;
      const n = await update(ids, (it) => ({ ...it, status: v }));
      if (n !== null) flash(`Marked ${n} as ${STATUS_LABEL[v].toLowerCase()}.`);
    } }, h('option', { value: '' }, 'Set status'), ...STATUSES.map((s) => h('option', { value: s }, STATUS_LABEL[s])));
    const del = confirmDelete
      ? h('span', { class: 'confirm', role: 'alert' }, `Delete ${ids.length} item${ids.length === 1 ? '' : 's'}? ${sync.connected() ? 'They go to the trash in Notion and disappear from everyone\'s list.' : 'This cannot be undone.'}`,
          h('button', { class: 'btn danger', 'data-testid': 'confirm-delete', onclick: async () => {
            try { await removeItems(ids); } catch (e) { flash('Could not delete: ' + e); return; }
            selected.clear(); confirmDelete = false; flash(`Deleted ${ids.length}.`);
          } }, 'Delete'),
          h('button', { class: 'btn secondary', onclick: () => { confirmDelete = false; render(); } }, 'Cancel'))
      : h('button', { class: 'btn ghost', 'data-testid': 'delete', onclick: () => { confirmDelete = true; render(); } }, 'Delete');
    swap(bulk,
      h('label', { class: 'selall' }, all, h('span', { 'data-testid': 'selected-count' }, `${ids.length} selected`)),
      tagGroup,
      status, del,
      h('button', { class: 'btn ghost', onclick: () => { selected.clear(); render(); } }, 'Clear'));
  }

  function historyCell(it: Item) {
    const points = historyPoints(it), prices = pricePoints(it);
    if (!points.length) return h('span', { class: 'spark-none' }, '–');
    const lo = Math.min(...prices), hi = Math.max(...prices);
    // Set as text: the label contains the currency string, which comes from the shop page.
    const cell = h('button', { class: 'hist', 'data-testid': 'history', 'aria-label': `Price history of ${it.name}: ${points.length} point${points.length === 1 ? '' : 's'}${prices.length > 1 ? `, low ${money(lo, it.currency)}, high ${money(hi, it.currency)}` : ''}` },
      prices.length < 2 ? h('span', { class: 'spark-none' }, 'since ' + ago(it.createdAt))
        : svg(`<svg class="spark" viewBox="0 0 72 22" width="72" height="22" aria-hidden="true" data-testid="spark"><polyline points="${sparkPoints(prices, 72, 22)}" fill="none" stroke="var(--chart-3)" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/></svg>`) as unknown as Node);
    tip.bind(cell, it);
    return cell;
  }

  function picture(it: Item) {
    const none = () => h('span', { class: 'noimg' }, svg(ICON.noimg));
    if (!it.images[0]) return none();
    const img = h('img', { alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', src: it.images[0], onerror: () => img.replaceWith(none()) });
    return img;
  }

  function priceCell(it: Item) {
    const ch = priceChange(it);
    return h('div', { class: 'price' },
      h('span', { class: 'money' }, money(it.price, it.currency)),
      ch ? h('span', { class: 'delta ' + (ch.diff < 0 ? 'down' : 'up'), title: `Saved at ${money(ch.from, it.currency)}` },
        (ch.diff < 0 ? '▼ ' : '▲ ') + money(Math.abs(ch.diff), it.currency) + ' since saved') : null,
      it.originalPrice && it.price !== null && it.originalPrice > it.price ? h('span', { class: 'was' }, 'was ' + money(it.originalPrice, it.currency)) : null);
  }

  function statusSelect(it: Item) {
    return h('select', { class: 'status s-' + it.status, 'aria-label': 'Status of ' + it.name, 'data-testid': 'row-status',
      onchange: async (e: Event) => { const v = (e.target as HTMLSelectElement).value as Status; await update([it.id], (x) => ({ ...x, status: v })); } },
      ...STATUSES.map((s) => h('option', { value: s, selected: s === it.status }, STATUS_LABEL[s])));
  }

  function editor(it: Item) {
    const open = drafts.get(it.id);
    if (open && (open.dirty() || open.el.contains(document.activeElement))) return open.el;
    const tags = picker({ kind: 'tags', multi: true, create: true, label: 'Tags', caption: 'Tags', testid: 'edit-tags', placeholder: 'add a tag', value: it.tags, options: () => facets(items).tags });
    const project = picker({ kind: 'projects', multi: false, create: true, label: 'Project', caption: 'Project', testid: 'edit-project', placeholder: 'no project', value: it.project ? [it.project] : [], options: () => facets(items).projects });
    const notes = h('textarea', { rows: 2, 'aria-label': 'Notes', 'data-testid': 'edit-notes' }, it.notes);
    const qty = h('input', { type: 'number', min: 1, required: true, value: it.qty, 'aria-label': 'Quantity', 'data-testid': 'edit-qty' });
    // What each field holds now, as text. A tag or project typed and not yet confirmed counts.
    const read = { tags: () => tags.get().join('\n'), project: () => project.get().join(''), notes: () => notes.value, qty: () => qty.value };
    const before = { tags: read.tags(), project: read.project(), notes: read.notes(), qty: read.qty() };
    const changed = (k: keyof typeof read) => read[k]() !== before[k];
    const el = h('div', { class: 'editor', role: 'group', 'aria-label': 'Edit ' + it.name, 'data-testid': 'editor' },
      tags.el, project.el, h('label', { class: 'qty' }, h('span', {}, 'Qty'), qty),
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
        h('button', { class: 'btn secondary', onclick: () => { drafts.delete(it.id); expanded = null; render(); } }, 'Cancel'),
        h('span', { class: 'meta' }, `Saved ${ago(it.createdAt)} from the ${it.capturedFrom} page · ${it.adapterVersion ?? 'manual'}`)));
    drafts.set(it.id, { el, dirty: () => (Object.keys(read) as (keyof typeof read)[]).some(changed) });
    return el;
  }

  // What a line and a card have in common.
  const check = (it: Item) => h('input', { type: 'checkbox', checked: selected.has(it.id), 'aria-label': 'Select ' + it.name, 'data-testid': 'row-check', onchange: (e: Event) => { (e.target as HTMLInputElement).checked ? selected.add(it.id) : selected.delete(it.id); render(); } });
  const nameAndSub = (it: Item) => [
    h('button', { class: 'name', title: view === 'gallery' ? it.name : null, 'data-testid': 'row-name', 'aria-expanded': String(expanded === it.id), onclick: () => { expanded = expanded === it.id ? null : it.id; render(); } }, it.name),
    h('div', { class: 'sub' }, [variantText(it.variants), siteName(it.site), it.seller && it.seller !== siteName(it.site) ? it.seller : null, it.addedBy && `added by ${it.addedBy}`].filter(Boolean).join(' · '))];
  const chips = (it: Item) => h('div', { class: 'tags' }, it.project ? chip('projects', it.project) : null, ...it.tags.map((t) => chip('tags', t)));
  const shopLink = (it: Item) => !hasLink(it) ? h('span', {}) : h('a', { class: 'open', href: it.url, target: '_blank', rel: 'noreferrer', 'data-testid': 'row-open', 'aria-label': 'Open ' + it.name + ' in the shop', title: 'Open in the shop' }, svg(ICON.ext));

  const line = (it: Item) => h('div', { class: 'row' + (selected.has(it.id) ? ' sel' : ''), role: 'row', 'data-testid': 'row', 'data-id': it.id },
    check(it), h('div', { class: 'product' }, picture(it), h('div', {}, ...nameAndSub(it))), chips(it),
    h('span', { class: 'r num' }, '×' + it.qty), priceCell(it), historyCell(it), statusSelect(it), shopLink(it));
  const card = (it: Item) => h('div', { class: 'card' + (selected.has(it.id) ? ' sel' : '') + (expanded === it.id ? ' editing' : ''), role: 'group', 'aria-label': it.name, 'data-testid': 'row', 'data-id': it.id },
    h('div', { class: 'pic' }, picture(it), h('label', { class: 'tick' }, check(it))),
    h('div', { class: 'about' }, ...nameAndSub(it)),
    h('div', { class: 'worth' }, priceCell(it), historyCell(it)),
    chips(it),
    h('div', { class: 'foot' }, statusSelect(it), h('span', { class: 'num' }, '×' + it.qty), shopLink(it)));

  function renderList(rows: Item[]) {
    list.classList.remove('gallery'); // the messages below are not cards
    if (!items.length) {
      list.replaceChildren(h('div', { class: 'empty' }, h('p', {}, 'Nothing saved yet. Open a product or cart page in any shop and click the OpenCart button in the toolbar.')));
      return;
    }
    if (!rows.length) {
      list.replaceChildren(h('div', { class: 'empty' }, h('p', {}, 'No items match these filters.'), h('button', { class: 'btn secondary', onclick: () => { Object.assign(f, emptyFilters()); search.value = ''; render(); } }, 'Clear filters')));
      return;
    }
    const gallery = view === 'gallery';
    const head = h('div', { class: 'row head', role: 'row' },
      h('span', {}), h('span', {}, 'Product'), h('span', {}, 'Tags'), h('span', { class: 'r' }, 'Qty'), h('span', { class: 'r' }, 'Price'), h('span', {}, 'History'), h('span', {}, 'Status'), h('span', {}));
    const focus = document.activeElement as HTMLElement | null, at = focus?.closest<HTMLElement>('[data-id]')?.dataset.id;
    list.classList.toggle('gallery', gallery);
    swap(list, ...(gallery ? [] : [head]), ...rows.flatMap((it) => {
      const as = JSON.stringify([view, it, selected.has(it.id), expanded === it.id]), old = shown.get(it.id);
      const row = old?.as === as ? old.el : gallery ? card(it) : line(it);
      shown.set(it.id, { as, el: row });
      return expanded === it.id ? [row, editor(it)] : [row];
    }));
    // A row that did change: the focus goes to the same control in the new one.
    if (at && !focus!.isConnected) shown.get(at)?.el.querySelector<HTMLElement>(`[data-testid="${focus!.dataset.testid}"]`)?.focus({ preventScroll: true });
  }

  liveQuery(() => db.items.toArray()).subscribe({ next: (v) => { items = v; render(); }, error: (e) => flash('Could not read the list: ' + e) });
  render();
}
