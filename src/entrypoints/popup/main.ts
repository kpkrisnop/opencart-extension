import '@/ui/base.css';
import './style.css';
import { liveQuery } from 'dexie';
import type { Adapter } from '@/lib/adapter-schema';
import { bundled, loadAdapters } from '@/lib/adapters';
import { dbOf, getYourName, saveItems } from '@/lib/db';
import { failedText, siteOf, sourceLabel, type ExtractOptions, type ExtractResult } from '@/lib/extract';
import { emptyExtracted, type Extracted } from '@/lib/extracted';
import { currentList, getLists, known as knownList, locked, setCurrentList, type List, type ListId } from '@/lib/lists';
import { toItem } from '@/lib/merge';
import { send } from '@/lib/messages';
import { savedOn, savedOrders, type SavedOrder } from '@/lib/orders';
import { readPageData } from '@/lib/page-data';
import { reportFiles } from '@/lib/report';
import type { Status } from '@/lib/schema';
import { variantText } from '@/lib/variants';
import { followColors } from '@/ui/chips';
import { hint } from '@/ui/hint';
import { icon } from '@/ui/icons';
import { fit, price } from '@/ui/label';
import { followLists, listQuery, mountSwitcher, wear } from '@/ui/lists';
import { mountMoveNotes, movedText, offerUndo, takeBack, transfer } from '@/ui/move';
import { picker } from '@/ui/picker';
import { facets, money, moneyParts, siteName, STATUS_LABEL } from '@/ui/logic';
import { followCart, followVariants, onlyAddressChanged, pageMark, sameProduct, type RowEdit, type VariantRow } from './follow';
import { mountNewestLine } from '@/ui/newest';
import { mountUpdate } from '@/ui/update';

/** The list that saves go to, and whose tags and projects are offered. Only this popup changes it: what another window does with the lists never does. */
let list: List;
/** With one list nothing here speaks of lists. */
let several = false;
let allLists: List[] = [];
/** This list was removed in another window. */
let gone = false;

const app = document.getElementById('app')!;
const $ = <T extends HTMLElement = HTMLInputElement>(sel: string) => app.querySelector(sel) as T;

function h(tag: string, attrs: Record<string, any> = {}, ...kids: (Node | string | null)[]) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) (el as any)[k] = v;
    else if (k === 'value') (el as HTMLInputElement).value = String(v);
    else if (k === 'checked') (el as HTMLInputElement).checked = !!v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...kids.filter((k): k is Node | string => k !== null));
  return el;
}

document.getElementById('open-list')!.onclick = (e) => {
  e.preventDefault();
  browser.tabs.create({ url: browser.runtime.getURL('/list.html' as any) + (several ? listQuery(list.id) : '') });
};

/** Tab to read: ?tabId= (used by E2E tests, which open the popup as a page) or the active tab. */
async function targetTab(): Promise<number> {
  const q = new URLSearchParams(location.search).get('tabId');
  if (q) return Number(q);
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) throw new Error('No active tab');
  return tab.id;
}

async function inPage<T, A extends unknown[]>(tabId: number, func: (...args: A) => T, ...args: A): Promise<Awaited<T>> {
  const [res] = await browser.scripting.executeScript({ target: { tabId }, func: func as any, args });
  return res?.result as Awaited<T>;
}

/** The extractor is injected anew each time: it keeps what it parsed from the page, which may be old by now. */
async function run<T, A extends unknown[]>(tabId: number, fn: (...args: A) => T, ...args: A): Promise<Awaited<T>> {
  await browser.scripting.executeScript({ target: { tabId }, files: ['/extractor.js'] });
  return inPage(tabId, fn, ...args);
}
/** What the page's own scripts keep in memory is only visible in their world. null: it could not be read. */
async function inMemory(tabId: number, ask: NonNullable<ExtractResult['ask']>) {
  const [res] = await browser.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: readPageData, args: [ask] }).catch(() => []);
  return Array.isArray(res?.result) ? res.result : null;
}
async function readPage(tabId: number): Promise<ExtractResult> {
  const adapters = await loadAdapters().catch(() => bundled);
  const read = (data: ExtractOptions['data'] | null) => run(tabId, (adapters: Adapter[], own: Adapter[], data: ExtractOptions['data'] | null) => (globalThis as any).__opencart.extract(adapters, own, data) as Promise<ExtractResult>, adapters, bundled, data);
  const r = await read(null);
  if (!r) throw new Error('the page gave no answer'); // Chrome gives null for an error in the page
  const rows = r.ask && r.items.length ? await inMemory(tabId, r.ask) : null, whole = (rows && (await read({ source: r.source, rows }))) || r;
  if (whole.mode === 'orders') await before.first();
  return whole;
}

/** What was saved with an order number, on all lists of this computer. It is only looked at for a page of orders, and then followed: another window can save too. */
const before = {
  saved: [] as SavedOrder[],
  problem: '',
  sub: null as { unsubscribe(): void } | null,
  first(again = false): Promise<void> {
    if (this.sub && !again) return Promise.resolve();
    this.sub?.unsubscribe();
    const ids = allLists.map((l) => l.id);
    return new Promise((done) => {
      const got = (saved: SavedOrder[], problem = '') => { this.saved = saved; this.problem = problem; done(); view?.known?.(); };
      this.sub = liveQuery(() => savedOrders(ids)).subscribe({ next: (saved) => got(saved), error: () => got([], 'OpenCart could not look up what was saved before. Check the rows yourself.') });
    });
  },
};

/** Replaces the children without taking the cursor out of a field that stays. */
function swap(parent: HTMLElement, ...kids: (Node | string)[]) {
  const f = document.activeElement as HTMLElement | null;
  parent.replaceChildren(...kids);
  if (f && parent.contains(f)) f.focus();
}

/** The tags and projects on the list, read again each time a menu opens. */
let known = { tags: [] as string[], projects: [] as string[] };
const loadKnown = async () => {
  const of = list.id, names = facets(await dbOf(of).items.toArray());
  if (of === list.id) known = names; // else: another list was chosen meanwhile
};
/** The list may have changed since the popup opened (or the page is slow): read again, then redraw the open menu. */
const reload = (p: () => ReturnType<typeof picker>) => void loadKnown().then(() => p().refresh()).catch(() => {});
let tagsPick: ReturnType<typeof picker>, projectPick: ReturnType<typeof picker>;

/** The shopper's own data. One set of fields for the whole time the popup is open: it stays when the product on the page changes. */
function metaFields() {
  loadKnown().catch(() => {});
  tagsPick = picker({ kind: 'tags', multi: true, create: true, label: 'Tags', caption: 'Tags', testid: 'tags', options: () => known.tags, onOpen: () => reload(() => tagsPick) });
  projectPick = picker({ kind: 'projects', multi: false, create: true, label: 'Project', caption: 'Project', testid: 'project', options: () => known.projects, onOpen: () => reload(() => projectPick) });
  return h('div', { class: 'own' }, tagsPick.el, projectPick.el);
}
/** What is seldom needed. A value that is missing or unclear never hides here: the view opens it then. */
const extra = h('div', { class: 'extra' }), moreWhat = h('span', {});
const source = h('p', { id: 'source', class: 'help' });
const more = h('details', { class: 'more', 'data-testid': 'more' }, h('summary', {}, icon('chevron'), 'More', moreWhat),
  h('div', { class: 'inside' }, extra, h('label', { class: 'f top' }, h('span', {}, 'Notes'), h('textarea', { id: 'notes', class: 'field', 'data-testid': 'notes', rows: 2 })), source)) as HTMLDetailsElement;

function readMeta() {
  return {
    // Text typed and not confirmed counts as picked.
    tags: tagsPick.get(),
    project: projectPick.get()[0] ?? null,
    notes: $('#notes').value.trim(),
  };
}

async function openWelcome() {
  const url = browser.runtime.getURL('/welcome.html');
  const [tab] = await browser.tabs.query({ url }); // often still open since the install
  if (tab?.id === undefined) return void (await browser.tabs.create({ url }));
  await browser.tabs.update(tab.id, { active: true });
  await browser.windows.update(tab.windowId, { focused: true });
  await send({ type: 'enter-name' }).catch(() => {}); // it may be in front already: put the cursor in the field
  // Over the page the popup would keep the keyboard. (The tests open it as a tab.)
  if (browser.extension.getViews({ type: 'popup' }).includes(window)) window.close();
}
const nameBox = () => h('div', { class: 'no-name', 'data-testid': 'no-name' },
  h('button', { type: 'button', class: 'btn primary', 'data-testid': 'enter-name', onclick: openWelcome }, 'Start onboarding'));

/** Without a name nothing can be saved: ask for it, and go on when it is there. */
async function named() {
  const entered = new Promise<void>((done) => browser.storage.onChanged.addListener((changes) => { if (changes.yourName?.newValue) done(); }));
  if (await getYourName()) return;
  app.replaceChildren(nameBox());
  await entered;
  app.replaceChildren(h('p', { class: 'reading' }, 'Reading page…'));
}

const FROM = { item: 'item', cart: 'cart', orders: 'listing' } as const;
/** Each of them is a new line, whatever is on the list already. Gives the ids of the lines. status: for one product, as the shopper chose. */
async function save(to: List, r: ExtractResult, picked: Extracted[], meta: ReturnType<typeof readMeta>, status: Status | undefined, addedBy: string): Promise<string[]> {
  // A millisecond apart, so that the list, newest first, keeps the order of the page.
  const at = Date.now(), items = picked.map((e, i) => toItem(e, { site: r.site, capturedFrom: FROM[r.mode], adapterVersion: r.source, addedBy, now: new Date(at - i).toISOString(), status, ...meta })), ids = items.map((it) => it.id);
  await locked('items', async () => saveItems(items, dbOf(await knownList(to.id)))); // not while the list is being removed
  if (several) setCurrentList(to.id).catch(() => {});
  send({ type: 'sync', list: to.id, ids }).catch(() => {});
  return ids;
}

/** The fields of one product, or the rows of a cart or of a page of orders. */
interface View {
  el: HTMLElement;
  /** Show a new read of the same page: everything the shopper did not edit. */
  update(r: ExtractResult): void;
  /** What Save would store now. */
  picked(): Extracted[];
  /** Rows: gives what to do when those that are ticked now are saved. */
  onSaved?(): () => void;
  /** The label of Save; null when there is nothing to save. to: the name of the list, when there are several. */
  label(to?: string): string | null;
  /** One product: it is saved as Want or as In cart, each with its own button. OpenCart cannot know what was clicked in the shop. */
  both?: true;
  /** A page of orders: what was saved before has changed, or another list was chosen. */
  known?(): void;
  /** Throws when something has to be filled in first, with the cursor there. */
  check(): void;
  /** Its part of "More", and what the closed "More" says is in it. */
  extra: HTMLElement[];
  more: string;
}

const missingBox = () => h('div', { class: 'note', hidden: true });
const noPicture = () => h('span', { class: 'noimg' }, icon('noimg'));
/** The sign for a currency, '' when it has none. */
const sign = (currency: string) => { const s = moneyParts(0, currency || null).find((p) => p.type === 'currency')?.value ?? ''; return s === currency ? '' : s; };
function ask(message: string, field: HTMLElement | null | undefined): never {
  field?.focus();
  throw new Error(message);
}

function itemView(first: ExtractResult): View {
  let e = first.items[0]!;
  const edited = new Set<string>();
  const FIELDS = [['name', 'Name', 'text'], ['price', 'Price', 'number'], ['currency', 'Currency', 'text'], ['qty', 'Quantity', 'number'], ['seller', 'Store', 'text'], ['url', 'Link', 'text']] as const;
  const input = {} as Record<(typeof FIELDS)[number][0], HTMLInputElement>;
  for (const [id, text, type] of FIELDS) {
    // The name wraps, so that a long one can be read. It is still one line of text.
    const field = id === 'name' ? { rows: 1, spellcheck: 'false', onkeydown: (ev: KeyboardEvent) => { if (ev.key === 'Enter' && !ev.isComposing) ev.preventDefault(); } } : { type, step: type === 'number' ? 'any' : null };
    input[id] = h(id === 'name' ? 'textarea' : 'input', { id: 'f-' + id, 'data-testid': 'field-' + id, 'aria-label': text, ...field, oninput: () => {
      if (id === 'name' && /[\r\n]/.test(input.name.value)) input.name.value = input.name.value.replace(/[\r\n]+/g, ' ');
      edited.add(id);
      sums();
    } }) as HTMLInputElement;
  }
  input.seller.className = input.url.className = 'field';
  input.price.placeholder = 'Price?';
  input.currency.placeholder = 'Currency?';
  input.qty.required = true;
  input.qty.min = '0';
  input.qty.setAttribute('aria-describedby', 'qty-hint');
  const qtyHint = h('p', { id: 'qty-hint', class: 'ask', 'data-testid': 'qty-hint' }, 'How many? The quantity is not clear from the page.');
  const symbol = h('span', { class: 'cur', 'aria-hidden': 'true' }), total = h('p', { class: 'total' });
  const cost = h('div', { class: 'p' }, symbol, input.price);
  /** What follows from the numbers: the total, the size of the price, and what is still asked for. */
  const sums = () => {
    const [p, n, cur] = [input.price.value, input.qty.value, input.currency.value.trim()];
    qtyHint.hidden = n !== '';
    symbol.textContent = sign(cur);
    cost.style.setProperty('--fit', fit((p || 'Price?') + (symbol.textContent.length > 1 ? 'x' : ''), 6).toFixed(3));
    total.textContent = p !== '' && Number(n) > 0 ? 'Total ' + money(Math.round(Number(p) * Number(n) * 100) / 100, cur || null) : '';
  };
  const step = (by: 1 | -1) => h('button', { type: 'button', tabindex: -1, 'aria-label': by > 0 ? 'One more' : 'One less', onclick: () => {
    const now = Number(input.qty.value) || 0;
    if (now + by <= 0) return;
    input.qty.value = String(+(now + by).toFixed(3));
    input.qty.dispatchEvent(new Event('input', { bubbles: true }));
  } }, icon(by > 0 ? 'plus' : 'minus'));

  let rows: VariantRow[] = [];
  const removed = new Set<string>();
  const list = h('div', { class: 'variants' });
  const addBtn = h('button', { type: 'button', class: 'btn secondary', 'data-testid': 'variant-add', onclick: () => {
    const row: VariantRow = { name: '', value: '', from: null, typed: true };
    rows.push(row);
    drawRows();
    nodes.get(row)!.name.focus();
    changed();
  } }, 'Add variant');
  /** Without a variant this stands in the form, not in More: a size that was not read must not pass unseen. */
  const noneText = h('span', { class: 'none' }), noVariant = h('div', { class: 'f', 'data-testid': 'no-variant' }, h('span', {}, 'Variants'), h('div', { class: 'add' })), moreVariant = h('div', { class: 'f' }, h('span', {}), h('div', { class: 'add' }));
  const nodes = new Map<VariantRow, { el: HTMLElement; name: HTMLInputElement; value: HTMLInputElement; remove: HTMLElement }>();
  function rowNodes(row: VariantRow) {
    const box = (k: 'name' | 'value', placeholder: string) => h('input', { type: 'text', class: 'field', 'data-testid': 'variant-' + k, placeholder, 'aria-label': k === 'name' ? 'Variant name' : 'Variant choice',
      oninput: (ev: Event) => { row[k] = (ev.target as HTMLInputElement).value; row.typed = true; } }) as HTMLInputElement;
    const name = box('name', 'Size'), value = box('value', 'Choice');
    const remove = h('button', { type: 'button', class: 'x', 'aria-label': 'Remove this variant', title: 'Remove', 'data-testid': 'variant-remove', onclick: () => {
      if (row.from) removed.add(row.from);
      const at = rows.indexOf(row);
      rows = rows.filter((o) => o !== row);
      drawRows();
      // Always to something in view: the row that took its place, else the one before, else "Add variant".
      const near = rows[at] ?? rows[at - 1];
      (near ? nodes.get(near)!.remove : addBtn).focus();
      changed();
    } }, icon('close'));
    return { el: h('div', { class: 'variant', 'data-testid': 'variant-row' }, name, value, remove), name, value, remove };
  }
  function drawRows() {
    for (const row of rows) {
      const n = nodes.get(row) ?? rowNodes(row);
      nodes.set(row, n);
      if (n.name.value !== row.name) n.name.value = row.name;
      if (n.value.value !== row.value) n.value.value = row.value;
    }
    const els = rows.map((row) => nodes.get(row)!.el);
    if (els.length !== list.children.length || els.some((el, i) => el !== list.children[i])) swap(list, ...els);
    noVariant.hidden = !!rows.length;
    moreVariant.hidden = !rows.length;
    noneText.textContent = e.variants.length ? 'None' : 'None found';
    const home = (rows.length ? moreVariant : noVariant).lastElementChild!;
    if (addBtn.parentElement === home) return;
    const focused = document.activeElement === addBtn;
    if (!rows.length) home.append(noneText);
    home.append(addBtn);
    if (focused) (rows.length ? nodes.get(rows[0]!)!.value : addBtn).focus();
  }

  const img = h('img', { alt: '', onerror: () => { img.hidden = true; none.hidden = false; } }) as HTMLImageElement, none = noPicture();
  const warn = missingBox();
  const specs = h('details', { class: 'specs', 'data-testid': 'specs' }, h('summary', {}), h('dl', { class: 'pairs' }));

  const update = (r: ExtractResult) => {
    e = r.items[0]!;
    for (const [id] of FIELDS) {
      const v = String(e[id] ?? '');
      if (!edited.has(id) && input[id].value !== v) input[id].value = v;
    }
    sums();
    rows = followVariants(rows, removed, e.variants);
    drawRows();
    if (!e.image) { img.hidden = true; none.hidden = false; img.removeAttribute('src'); }
    else if (img.getAttribute('src') !== e.image) { img.hidden = false; none.hidden = true; img.src = e.image; }
    const missing = r.missing[0] ?? [];
    warn.hidden = !missing.length;
    warn.textContent = `Not found on this page: ${missing.map((m) => (m === 'url' ? 'link' : m)).join(', ')}. Fill it in, or report a problem.`;
    if (missing.includes('url')) more.open = true;
    const pairs = Object.entries(e.specs);
    specs.hidden = !pairs.length;
    specs.firstElementChild!.textContent = `Specs (${pairs.length})`;
    specs.lastElementChild!.replaceChildren(...pairs.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
  };
  update(first);

  const text = (id: keyof typeof input) => input[id].value.trim() || null;
  const num = (id: keyof typeof input) => (text(id) === null ? null : Number(text(id)));
  return {
    el: h('div', { class: 'view' }, warn,
      h('div', { class: 'what' }, h('span', { class: 'pic' }, img, none), input.name),
      h('div', { class: 'stand' },
        h('div', { class: 'label big' },
          h('div', { class: 'cost' }, h('div', { class: 'cap' }, h('label', { for: 'f-price' }, 'Price'), input.currency), cost),
          h('div', { class: 'count' }, h('label', { for: 'f-qty' }, 'Quantity'), h('div', { class: 'step' }, step(-1), input.qty, step(1)), total)),
        h('div', { class: 'rail' })),
      qtyHint,
      h('fieldset', { 'data-testid': 'field-variants' }, h('legend', { class: 'vh' }, 'Variants'), list, noVariant)),
    extra: [h('label', { class: 'f' }, h('span', {}, 'Store'), input.seller), h('label', { class: 'f' }, h('span', {}, 'Link'), input.url), moreVariant, specs],
    more: 'store, link, notes, specs',
    update,
    both: true,
    label: () => '',
    // A row without a name and a choice is one that was added and not used.
    picked: () => [{ ...e, name: text('name'), price: num('price'), currency: text('currency'), qty: num('qty'), seller: text('seller'), url: text('url'),
      variants: rows.map((v) => ({ name: v.name.trim() || null, value: v.value.trim() })).filter((v) => v.name || v.value) }],
    check: () => {
      if (!(Number(input.qty.value) > 0)) ask(`Fill in the quantity of "${text('name') ?? 'this item'}"`, input.qty);
      const open = rows.find((v) => v.name.trim() && !v.value.trim());
      if (open) ask(`Fill in or remove the variant "${open.name.trim()}"`, nodes.get(open)!.value);
    },
  };
}

/** The rows of a cart, or of a page of orders. */
function rowsView(first: ExtractResult): View {
  /** typed: the quantity was changed here. saved: the lists that have this row of this order already. */
  interface Row { e: Extracted; box: HTMLInputElement; qty: HTMLInputElement; el: HTMLElement; note: HTMLElement; typed: boolean; saved: ListId[] }
  const orders = first.mode === 'orders';
  let rows: Row[] = [], read = first;
  /** Everything was unticked by hand: what loads later is not ticked by itself either. */
  let none = false;
  const all = h('input', { type: 'checkbox', checked: true, 'data-testid': 'all-rows', oninput: () => { // before the button is drawn, which looks at the rows
    none = !all.checked;
    // What was saved before is ticked one by one, on purpose.
    for (const r of rows) r.box.checked = all.checked && !r.saved.length;
  } }) as HTMLInputElement;
  const count = h('span', {}), sum = h('b', { class: 'sum' }), list_ = h('ul', { class: 'rows' }), warn = missingBox();
  const left = h('p', { class: 'help', hidden: true, 'data-testid': 'left-out' });
  const row = (e: Extracted, edit: RowEdit): Row => {
    const box = h('input', { type: 'checkbox', checked: edit.ticked, 'data-testid': 'row-checkbox', 'aria-label': `Save ${e.name ?? 'this row'}` }) as HTMLInputElement;
    const typed = edit.qty !== '', value = typed || !orders ? edit.qty : e.qty ?? '';
    const qty = h('input', { class: 'field', type: 'number', min: 0, step: 'any', value, placeholder: 'Qty?', 'aria-label': `Quantity of ${e.name ?? 'this row'}`, 'data-testid': 'row-qty', oninput: () => { r.typed = true; } }) as HTMLInputElement;
    // In a cart the shopper fills in a quantity only where the page shows none, or did so before the page showed one.
    const askQty = e.qty === null || (typed && !orders);
    const pic = h('span', { class: 'pic' }, e.image ? h('img', { src: e.image, alt: '', onerror: (ev: Event) => (ev.target as HTMLElement).replaceWith(noPicture()) }) : noPicture());
    const note = h('div', { class: 'before', hidden: true, 'data-testid': 'row-saved' });
    const el = h('li', { 'data-testid': orders ? 'order-row' : 'cart-row' }, box, pic,
      h('div', { class: 'about' }, h('div', { class: 'name', title: e.name }, e.name ?? 'No name'),
        // How the order stands, unless it has simply arrived.
        h('div', { class: 'help' }, [variantText(e.variants), e.seller, !e.orderDone && e.orderStatus].filter(Boolean).join(' · ')), note,
        askQty ? h('label', { class: 'ask' }, 'How many? Not clear from the page.', qty) : null),
      h('div', { class: 'worth' }, h('span', { class: 'label' }, price(e.price, e.currency, 7)), askQty ? null : orders ? h('label', { class: 'times' }, '×', qty) : h('span', { class: 'num' }, `×${e.qty}`)));
    const r: Row = { e, box, qty, el, note, typed, saved: [] };
    return r;
  };
  const edit = (r: Row): RowEdit => ({ ticked: r.box.checked, qty: r.typed || !orders ? r.qty.value : '' });
  const savedNow = (es: Extracted[]) => (orders ? savedOn(es, read.site, before.saved) : es.map(() => []));
  /** What was saved before is marked. A row that was saved just now is unticked too, so the same click cannot save it twice; none is ever ticked by this. */
  const mark = (es = savedNow(rows.map((r) => r.e))) => rows.forEach((r, i) => {
    const on = es[i]!;
    if (on.length && !r.saved.length && r.el.isConnected) r.box.checked = false;
    r.saved = on;
    r.note.hidden = !on.length;
    r.note.textContent = 'Already saved' + (!on.length || on.includes(list.id) ? '' : ' on ' + on.map((id) => allLists.find((l) => l.id === id)?.name).filter(Boolean).join(' and '));
  });
  const update = (r: ExtractResult) => {
    read = r;
    const on = savedNow(r.items), edits = followCart(rows.map((x) => x.e), rows.map(edit), r.items, (_, i) => !none && !on[i]!.length, orders);
    const old = rows;
    // A row that shows the same as before keeps its element, and the cursor in it.
    const kept = new Set<Row>();
    rows = r.items.map((e, i) => {
      const same = old.find((o) => !kept.has(o) && JSON.stringify(o.e) === JSON.stringify(e) && edit(o).ticked === edits[i]!.ticked && edit(o).qty === edits[i]!.qty);
      if (same) kept.add(same);
      return same ?? row(e, edits[i]!);
    });
    mark(on);
    if (rows.length !== old.length || rows.some((x, i) => x !== old[i])) swap(list_, ...rows.map((x) => x.el));
    list_.hidden = !rows.length;
    count.textContent = `${rows.length} ${orders ? 'on this page' : 'in this cart'}`;
    left.hidden = !r.leftOut;
    left.textContent = `Left out: ${r.leftOut} order${r.leftOut === 1 ? '' : 's'}, cancelled, refunded or not paid.`;
    const incomplete = r.items.some((e, i) => (orders ? !e.name || e.price === null : r.missing[i]?.length));
    const unsure = orders ? r.items.filter((e) => !e.productId).length : 0;
    warn.textContent = [orders ? before.problem : '',
      !rows.length && orders && !r.leftOut ? 'No orders were found on this page. If there are some, report a problem.' : '',
      !rows.length && !orders ? 'This looks like a cart, but no products were found. You can report a problem.' : '',
      unsure ? `For ${unsure === 1 ? 'one row the page does not say for certain which product it is. It' : `${unsure} rows the page does not say for certain which products they are. They`} can be saved, without a link to the shop.` : '',
      incomplete ? `Some rows have no ${orders ? 'name or price' : 'name, price or link'}.` : ''].filter(Boolean).join(' ');
    warn.hidden = !warn.textContent;
  };
  update(first);
  const ticked = () => rows.filter((r) => r.box.checked);
  const qtyOf = (r: Row) => (r.qty.value !== '' ? Number(r.qty.value) : orders ? null : r.e.qty);
  return {
    el: h('div', { class: 'view cart' }, warn, h('div', { class: 'all' }, h('label', { class: 'pick' }, all, count), sum), list_, left),
    extra: [],
    more: 'notes',
    update,
    known: () => { mark(); if (ready) refresh(); },
    label: (to) => {
      const some = ticked(), fresh = rows.filter((r) => !r.saved.length);
      all.checked = !!some.length && fresh.every((r) => r.box.checked);
      all.indeterminate = !!some.length && !all.checked;
      all.disabled = !some.length && !fresh.length;
      // A sum that leaves something out would look like the whole price.
      const t: Record<string, number> = {};
      let whole = some.length > 0;
      for (const r of some) {
        const n = qtyOf(r);
        if (r.e.price === null || !n) whole = false;
        else t[r.e.currency ?? ''] = Math.round(((t[r.e.currency ?? ''] ?? 0) + r.e.price * n) * 100) / 100;
      }
      sum.textContent = whole ? 'Total ' + Object.entries(t).map(([cur, v]) => money(v, cur || null)).join(' + ') : '';
      if (!some.length) return null;
      return orders ? `Save ${some.length} as Bought${to === undefined ? '' : ' to ' + to}` : `Save ${some.length} ${to === undefined ? 'selected' : 'to ' + to}`;
    },
    picked: () => ticked().map((r) => ({ ...r.e, qty: qtyOf(r) })),
    // Also a row that was saved before and ticked again on purpose: the next save must not take it once more.
    onSaved: () => { const some = ticked(); return () => some.forEach((r) => { r.box.checked = false; }); },
    check: () => {
      const open = ticked().find((r) => !((qtyOf(r) ?? 0) > 0));
      if (open) ask(`Fill in the quantity of "${open.e.name ?? 'this item'}"`, open.qty);
    },
  };
}

let view: View, result: ExtractResult, shown = '', tabId = -1; // -1: no tab found
/** A save or report is running: the page is not read then, and a read that was under way is dropped. */
let busy = false;
/** Counts changed fields, to notice one that changed while a save was running. */
let edits = 0;

const page = h('div', { id: 'page' });
const failedBox = h('p', { class: 'note', role: 'status', hidden: true, 'data-testid': 'reader-failed' });
const msg = h('div', { 'data-testid': 'status', role: 'status' });
const btn = h('button', { type: 'button', class: 'btn primary', 'data-testid': 'save', onclick: () => onSave(view.both ? 'want' : result.mode === 'orders' ? 'bought' : undefined) }, 'Save') as HTMLButtonElement;
const cartBtn = h('button', { type: 'button', class: 'btn primary', 'data-testid': 'save-in-cart', onclick: () => onSave('in-cart') }) as HTMLButtonElement;
const lockSave = (off: boolean) => { btn.disabled = cartBtn.disabled = off; };
/** "Move to…" beside "Saved 1 to Company": for the lines of that save. */
let last: { on: List; ids: string[] } | null = null;
const mover = mountSwitcher({ other: 'Move to…', label: () => 'Move to…', pick: (to) => onMove(to) });
function offerMove(on: List, ids: string[]) {
  last = several && ids.length ? { on, ids } : null;
  if (last) mover.set(allLists, on);
  mover.show(!!last);
}
const say = (cls: string, text: string) => { msg.className = cls; msg.textContent = text; };
function sayWithUndo(cls: string, text: string, undo: () => void) {
  msg.className = cls;
  offerUndo(msg, text, undo, () => say(cls, text));
}
async function undoMove(on: List, to: List, by: string) {
  if (busy) return;
  const at = edits;
  busy = true;
  mover.show(false);
  say('', 'Undoing…');
  const r = await takeBack(on, to, by, false), cls = r.ended ? '' : r.stay ? 'err' : 'ok';
  if (r.again) sayWithUndo(cls, r.text, () => undoMove(on, to, by));
  else say(cls, r.text);
  r.ended?.then(() => { if (msg.textContent === r.text) say('', ''); });
  if (r.ids.length) {
    setCurrentList(on.id).catch(() => {});
    offerMove(on, r.ids);
  }
  busy = false;
  if (document.activeElement === document.body) mover.el.querySelector('button')!.focus({ preventScroll: true });
  if (edits !== at) lockSave(view.label() === null);
}
async function onMove(to: List) {
  if (busy || !last) return;
  const { on, ids } = last, at = edits;
  busy = true;
  mover.show(false);
  try {
    say('', `Moving to ${to.name}…`); // it goes on when this window is closed
    const r = await transfer(on, to, ids, { fresh: true }), n = r.done.length, text = movedText(r, to, false);
    if (r.open) say('err', `Save or cancel your changes to "${r.open}" on the list first. Nothing was moved.`);
    else if (r.late) { const { text, ended } = r.late; say('', text); ended.then(() => { if (msg.textContent === text) say('', ''); }); }
    else if (n) {
      setCurrentList(to.id).catch(() => {}); // the next save is probably for this one
      const cls = r.left.length ? 'err' : 'ok';
      if (r.by) sayWithUndo(cls, text, () => undoMove(on, to, r.by)); else say(cls, text);
    } else say('err', text || 'Nothing was moved: the item is no longer on the list.');
    if (r.open) offerMove(on, ids);
    else offerMove(to, r.done);
  } catch (e) {
    say('err', 'Could not finish: ' + ((e as Error).message ?? e) + ' Nothing is lost. Try again.');
    offerMove(on, ids);
  } finally { busy = false; }
  if (document.activeElement === document.body) mover.el.querySelector('button')!.focus({ preventScroll: true });
  if (edits !== at) lockSave(view.label() === null);
}
const reported = h('p', { class: 'help', role: 'status', hidden: true });
const reportBtn = h('button', { type: 'button', class: 'btn ghost', 'data-testid': 'report', onclick: onReport }, 'Report a problem') as HTMLButtonElement;

/** The button names the list that a click on it saves to. */
function drawSave() {
  const to = several ? list.name : undefined, label = view.label(to);
  cartBtn.hidden = !view.both;
  if (view.both) for (const [b, status] of [[btn, 'want'], [cartBtn, 'in-cart']] as const) b.replaceChildren(icon(status), h('span', {}, 'Save as ' + STATUS_LABEL[status], to === undefined ? null : h('small', {}, ' to ' + to)));
  hint(btn, view.both ? 'save-want' : null);
  hint(cartBtn, view.both ? 'save-in-cart' : null);
  if (!view.both) btn.textContent = label ?? (to === undefined ? 'Save 0 selected' : 'Save 0 to ' + to);
  return label;
}

/** The rows were marked again by themselves: what was said about the last save stays, and Save is never unlocked by this. */
function refresh() {
  if (drawSave() === null) lockSave(true);
}

/** A field changed, and "Saved" was about the choice that was saved. */
function changed() {
  edits++;
  const label = drawSave();
  if (busy) return;
  if (gone) return lost();
  lockSave(label === null);
  msg.className = '';
  msg.replaceChildren();
  offerMove(list, []);
}

/** Never on to another list by itself: the click that was meant for this one would put the item on one that others see. */
function lost() {
  const [first] = allLists as [List];
  lockSave(true);
  offerMove(list, []);
  msg.className = '';
  msg.replaceChildren(h('div', { class: 'note asks', role: 'alert', 'data-testid': 'gone' }, h('p', {}, `"${list.name}" was removed from this computer. Nothing can be saved to it.`),
    h('div', { class: 'line' }, h('button', { type: 'button', class: 'btn secondary', 'data-testid': 'gone-open', onclick: () => chooseList(first) }, `Use ${first.name} instead`))));
}

async function onSave(status?: Status) {
  if (busy || gone) return;
  busy = true;
  lockSave(true);
  msg.className = '';
  msg.replaceChildren();
  offerMove(list, []);
  const at = edits, to = list;
  try {
    view.check();
    // All of it as it was at the click: after the first wait another list can be chosen, and its fields are empty.
    const now = [result, view.picked(), readMeta()] as const;
    const saved = view.onSaved?.(), name = await getYourName();
    if (!name) {
      msg.replaceChildren(h('p', { class: 'err' }, 'Your name is missing.'), nameBox());
      msg.querySelector('button')!.focus({ preventScroll: true });
    } else {
      const ids = await save(to, ...now, status, name);
      saved?.();
      drawSave();
      say('ok', `Saved ${ids.length}${several ? ` to ${to.name}` : ''}`);
      offerMove(to, ids);
      if (edits === at) return; // the same click once more would save it twice
    }
  } catch (e) { say('err', String((e as Error).message ?? e)); } finally { busy = false; }
  if (gone) return lost();
  lockSave(view.label() === null);
}

async function onReport() {
  if (busy) return;
  busy = reportBtn.disabled = true;
  const r = result;
  try {
    const html = await run(tabId, () => (globalThis as any).__opencart.snapshot() as string);
    const at = new Date().toISOString();
    const dir = `opencart-reports/${r.site.replace(/[^\w.-]/g, '_')}/${at.replace(/[:.]/g, '-')}`;
    for (const f of reportFiles(r, html, at)) {
      const url = URL.createObjectURL(new Blob([f.text], { type: f.type }));
      await browser.downloads.download({ url, filename: `${dir}/${f.name}`, saveAs: false });
    }
    reported.textContent = `Report saved to Downloads/${dir}`;
  } catch (e) {
    reportBtn.disabled = false;
    reported.textContent = String(e);
  } finally { busy = false; }
  reported.hidden = false;
}

/** What "Saved" is about. A price that ticks must not take it away. */
const essence = () => JSON.stringify(view.picked().map((e) => [e.productId, e.name, e.variants, e.qty, e.orderId]));

/** Show a read of the page: the first one, a changed choice, or another product. */
function show(r: ExtractResult) {
  const json = JSON.stringify(r);
  if (json === shown) return;
  shown = json;
  source.textContent = sourceLabel(r);
  document.getElementById('shop')!.textContent = siteName(r.site) + (r.mode === 'orders' ? ' orders' : '') + (r.source === 'generic' || !r.verified ? ' · check the values' : '');
  const failed = failedText(r);
  if (failedBox.textContent !== failed) failedBox.textContent = failed;
  failedBox.hidden = !failed;
  if (view && sameProduct(result, r)) {
    const before = essence();
    result = r;
    view.update(r);
    if (essence() !== before) changed();
    return;
  }
  result = r;
  view = (r.mode === 'item' ? itemView : rowsView)(r);
  page.replaceChildren(view.el);
  extra.replaceChildren(...view.extra);
  moreWhat.textContent = view.more;
  reportBtn.disabled = false;
  reported.hidden = true;
  changed();
}

const LOOK_MS = 500, SETTLE_MS = 3000;
/** Follows the page while the popup is open. One loop, one step at a time, so two reads can never overlap. */
async function follow(mark: string) {
  let next = '', since = 0;
  for (let wait = LOOK_MS; ;) {
    await new Promise((done) => setTimeout(done, wait));
    wait = LOOK_MS;
    if (busy) continue;
    try {
      const now = await inPage(tabId, pageMark);
      if (now === mark || busy) continue;
      const t = performance.now();
      const r = await readPage(tabId);
      // On a big page that never stops changing, reading takes at most about a tenth of the time.
      wait = Math.min(5000, Math.max(LOOK_MS, 10 * (performance.now() - t)));
      if (busy) continue; // read again after the save
      // A shop changes the address first and the product a moment later: show another product only when two reads agree on it.
      const id = JSON.stringify([r.pageUrl, r.items[0]?.productId, r.items[0]?.name]);
      if (id !== next) {
        next = id;
        since = performance.now();
        if (!sameProduct(result, r)) continue;
      }
      // Everything but the address is as before: probably still the old product. After a while it is one that looks the same.
      if (onlyAddressChanged(result, r) && performance.now() - since < SETTLE_MS) continue;
      show(r);
      mark = now;
    } catch { /* The page is loading, or closed: keep what is shown and look again. */ }
  }
}

const band = mountSwitcher({ lead: 'Save to', label: (name) => `Save to ${name}. Choose the list`, pick: chooseList });
document.getElementById('band')!.append(band.el);
/** The fields are there, so there is something to save. */
let ready = false;

/** After a change of the lists in another window. The list stays the same one, maybe with another name or colour. */
function showLists(lists: List[]) {
  const here = lists.find((l) => l.id === list.id);
  gone = !here;
  list = here ?? list;
  several = lists.length > 1 || gone;
  const same = allLists.map((l) => l.id).join() === lists.map((l) => l.id).join();
  allLists = lists;
  if (before.sub && !same) void before.first(true); else view?.known?.();
  document.body.classList.toggle('many', several);
  wear(list);
  band.set(lists, list);
  band.show(several && ready);
  if (ready) drawSave();
  if (ready && gone && !busy) lost();
}
/** Tags and projects belong to a list. What was read from the page, the quantity and the notes stay. */
function chooseList(to: List) {
  tagsPick.clear();
  projectPick.clear();
  known = { tags: [], projects: [] };
  useList(to);
  setCurrentList(to.id).catch(() => {});
  loadKnown().catch(() => {});
  getLists().then(showLists).catch(() => {});
  changed();
}
function useList(to: List) {
  list = to;
  gone = false;
  followColors(to.id);
  // Read the shared list now: its tags and projects are offered here.
  send({ type: 'sync', list: to.id, maxAge: 10_000 }).catch(() => {});
}

(async () => {
  const tab = targetTab(); // now: it can be another tab after the name was entered
  tab.catch(() => {});
  const id = await currentList();
  useList((await getLists()).find((l) => l.id === id)!);
  await followLists(showLists);
  await named();
  try {
    tabId = await tab;
    const mark = await inPage(tabId, pageMark);
    const r = await readPage(tabId);
    app.replaceChildren(failedBox, page, metaFields(), more, h('div', { class: 'actions' }, h('div', { class: 'told' }, msg, mover.el), h('div', { class: 'saves' }, btn, cartBtn), reportBtn, reported));
    app.addEventListener('input', (ev) => { if (!msg.contains(ev.target as Node)) changed(); });
    show(r);
    ready = true;
    showLists(await getLists());
    follow(mark);
  } catch (e) {
    const error = String((e as Error).message ?? e);
    app.replaceChildren(h('div', { class: 'unread' }, h('p', { 'data-testid': 'error' }, h('b', {}, 'Can\'t read this page: '), error), h('p', { class: 'help' }, 'Open a product, a cart or your orders in a shop, then click OpenCart again.')));
    // A shop page can still be reported; Chrome's own pages cannot.
    const url = (await browser.tabs.get(tabId).catch(() => null))?.url ?? '';
    if (!/^https?:/.test(url)) return;
    result = { mode: 'item', site: siteOf(url), pageUrl: url, source: 'none', verified: true, items: [emptyExtracted()], missing: [[]], failed: [{ source: 'popup', error }] };
    app.append(h('div', { class: 'actions' }, reportBtn, reported));
  }
})();
mountMoveNotes();
mountUpdate();
mountNewestLine(document.getElementById('where')!);
