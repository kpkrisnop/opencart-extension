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
import { readPageData } from '@/lib/page-data';
import { canSortAgain, countToSort, recordedRows, recordPurchases, sortAgain, type Found } from '@/lib/purchases';
import { reportFiles } from '@/lib/report';
import type { Answers, Duplicate, Kind, Option } from '@/lib/save-plan';
import type { Status } from '@/lib/schema';
import { variantText } from '@/lib/variants';
import { getConfig, settleClash } from '@/sinks/notion';
import { followColors } from '@/ui/chips';
import { hint } from '@/ui/hint';
import { icon } from '@/ui/icons';
import { fit, price } from '@/ui/label';
import { followLists, listQuery, mountSwitcher, TO_SORT, wear } from '@/ui/lists';
import { mountMoveNotes, movedText, offerUndo, takeBack, transfer } from '@/ui/move';
import { picker } from '@/ui/picker';
import { facets, money, moneyParts, siteName, STATUS_LABEL } from '@/ui/logic';
import { aboutTexts, answerText, savedText } from './answers';
import { followCart, followVariants, onlyAddressChanged, pageMark, sameProduct, type RowEdit, type VariantRow } from './follow';
import { againText, ordersNote, recordedText, rowKeys, short, stateText } from './orders';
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
/** What the page's own scripts keep in memory is only visible in their world. null: it could not be read. */
async function inMemory(tabId: number, ask: NonNullable<ExtractResult['ask']>) {
  const [res] = await browser.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: readPageData, args: [ask] }).catch(() => []);
  return Array.isArray(res?.result) ? res.result : null;
}

/** The extractor is injected anew each time: it keeps what it parsed from the page, which may be old by now. */
async function run<T, A extends unknown[]>(tabId: number, fn: (...args: A) => T, ...args: A): Promise<Awaited<T>> {
  await browser.scripting.executeScript({ target: { tabId }, files: ['/extractor.js'] });
  return inPage(tabId, fn, ...args);
}
async function readPage(tabId: number): Promise<ExtractResult> {
  const adapters = await loadAdapters().catch(() => bundled);
  const read = (data: ExtractOptions['data'] | null) => run(tabId, (adapters: Adapter[], own: Adapter[], data: ExtractOptions['data'] | null) => (globalThis as any).__opencart.extract(adapters, own, data) as Promise<ExtractResult>, adapters, bundled, data);
  const r = await read(null);
  if (!r) throw new Error('the page gave no answer'); // Chrome gives null for an error in the page
  const rows = r.ask && r.items.length ? await inMemory(tabId, r.ask) : null;
  return (rows && (await read({ source: r.source, rows }))) || r;
}

/** A key that is still held down does not press the button that has just got the focus. */
function onePress(e: KeyboardEvent) { if (e.repeat) e.preventDefault(); }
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

interface Saved { text: string; /** Lines that are new. None when one was joined with an older line: moving that would take the older one along. */ fresh: string[] }
/** What was saved, or the products that are already on the list: then nothing was saved yet. */
async function save(to: List, r: ExtractResult, picked: Extracted[], meta: ReturnType<typeof readMeta>, status: Status | undefined, answers: Answers, addedBy: string): Promise<Saved | Duplicate[]> {
  const cart = r.mode === 'cart', items = picked.map((e) => toItem(e, { site: r.site, capturedFrom: cart ? 'cart' : 'item', adapterVersion: r.source, addedBy, status, ...meta }));
  await settleClash(); // or a line that goes could be deleted in the Notion database of another list
  const res = await locked('items', async () => { // not while the list is being removed
    const db = dbOf(await knownList(to.id)), c = await getConfig(to.id);
    return saveItems(items, answers, db, c?.token ? c.dataSourceId : null);
  });
  if (res.duplicates.length) return res.duplicates;
  if (several) setCurrentList(to.id).catch(() => {});
  if (res.ids.length) send({ type: 'sync', list: to.id, ids: res.ids }).catch(() => {});
  return { text: savedText(res, cart, several ? to.name : undefined), fresh: res.saved.some((x) => x.merged) ? [] : res.saved.map((x) => x.item.id) };
}

const ALL: Record<Kind, string> = { add: 'Add all', replace: 'Replace all', update: 'Update all', separate: 'All as new lines' };

/** What is already on the list, what each answer will give, and one answer for all of it or one per product. */
function duplicateBox(to: List, dups: Duplicate[], answer: (a: Answers) => void) {
  const about = (d: Duplicate) => [h('strong', { class: 'name' }, d.lines[0]!.name), ...aboutTexts(d).map((t) => h('p', {}, t))];
  const already = 'Already on the list' + (several ? ` "${to.name}"` : '');
  const box = (...kids: (Node | null)[]) => h('div', { class: 'dup', role: 'group', tabindex: -1, 'aria-label': 'Already on the list', 'data-testid': 'duplicate' }, ...kids);
  const again = dups.some((d) => d.again) ? h('p', { class: 'ask', 'data-testid': 'dup-again' }, 'The list has changed meanwhile, so please answer again.') : null;
  // It comes up under the pointer: the second click of a double click on Save is no answer.
  const button = (kind: Kind, label: string, pick: (d: Duplicate) => Option) =>
    h('button', { type: 'button', class: 'btn secondary', 'data-testid': 'dup-' + kind, onclick: (ev: MouseEvent) => ev.detail < 2 && answer(Object.fromEntries(dups.map((d) => [d.key, { option: pick(d).id, seen: d.seen }]))) }, label);
  const [one] = dups as [Duplicate];
  if (dups.length === 1) return box(h('h2', {}, already + '. Nothing is saved yet.'), again, ...about(one), h('div', { class: 'answers' }, ...one.options.map((o) => button(o.kind, answerText(o, one), () => o))));

  const chosen: Answers = {};
  const go = h('button', { type: 'button', class: 'btn primary', disabled: true, 'data-testid': 'dup-save', onclick: () => answer(chosen) }, 'Save with these answers') as HTMLButtonElement;
  // For all at once only what is one clear answer for each of them.
  const all = (Object.keys(ALL) as Kind[]).filter((k) => dups.every((d) => d.options.filter((o) => o.kind === k).length === 1));
  return box(
    h('h2', {}, `${already}: ${dups.length} products. Nothing is saved yet.`), again,
    all.length ? h('div', { class: 'answers' }, ...all.map((k) => button(k, ALL[k], (d) => d.options.find((o) => o.kind === k)!))) : null,
    h('p', { class: 'help' }, all.length ? 'Or answer for each:' : 'Answer for each:'),
    ...dups.map((d, i) => h('fieldset', { 'data-testid': 'dup-row', 'aria-label': d.lines[0]!.name }, ...about(d),
      ...d.options.map((o) => h('label', { class: 'pick' },
        h('input', { type: 'radio', name: 'dup' + i, 'data-testid': 'dup-row-' + o.kind, onchange: () => { chosen[d.key] = { option: o.id, seen: d.seen }; go.disabled = Object.keys(chosen).length < dups.length; } }), answerText(o, d))))),
    go,
  );
}

/** The fields of one product, or the rows of a cart or of a page of orders. */
interface View {
  el: HTMLElement;
  /** Show a new read of the same page: everything the shopper did not edit. */
  update(r: ExtractResult): void;
  /** What Save would store now. */
  picked(): Extracted[];
  /** The label of Save; null when there is nothing to save. to: the name of the list, when there are several. */
  label(to?: string): string | null;
  /** One product: it is saved as Want or as In cart, each with its own button. OpenCart cannot know what was clicked in the shop. */
  both?: true;
  /** Orders: what the button says while there is nothing to save. */
  idle?(): string;
  /** Orders: keep the ticked rows as purchases to sort, instead of saving them on the list. Gives what to say. */
  record?(to: List, by: string): Promise<string>;
  /** Orders: another list was chosen, or the lists changed. */
  relist?(other: boolean): void;
  /** Orders: what was said about the last recording is gone. */
  quiet?(): void;
  /** Another view takes its place. */
  end?(): void;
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

function cartView(first: ExtractResult): View {
  interface Row { e: Extracted; box: HTMLInputElement; qty: HTMLInputElement; el: HTMLElement }
  let rows: Row[] = [];
  const all = h('input', { type: 'checkbox', checked: true, 'data-testid': 'all-rows', onchange: () => { rows.forEach((r) => (r.box.checked = all.checked)); changed(); } }) as HTMLInputElement;
  const count = h('span', {}), sum = h('b', { class: 'sum' }), list = h('ul', { class: 'rows' }), warn = missingBox();
  const row = (e: Extracted, edit: RowEdit): Row => {
    const box = h('input', { type: 'checkbox', checked: edit.ticked, 'data-testid': 'row-checkbox', 'aria-label': `Save ${e.name ?? 'this row'}` }) as HTMLInputElement;
    const qty = h('input', { class: 'field', type: 'number', min: 0, step: 'any', value: edit.qty, placeholder: 'Qty?', 'aria-label': `Quantity of ${e.name ?? 'this row'}`, 'data-testid': 'row-qty' }) as HTMLInputElement;
    // The shopper fills in a quantity only where the page shows none, or did so before the page showed one.
    const askQty = e.qty === null || edit.qty !== '';
    const pic = h('span', { class: 'pic' }, e.image ? h('img', { src: e.image, alt: '', onerror: (ev: Event) => (ev.target as HTMLElement).replaceWith(noPicture()) }) : noPicture());
    const el = h('li', { 'data-testid': 'cart-row' }, box, pic,
      h('div', { class: 'about' }, h('div', { class: 'name', title: e.name }, e.name ?? 'No name'),
        h('div', { class: 'help' }, [variantText(e.variants), e.seller].filter(Boolean).join(' · ')),
        askQty ? h('label', { class: 'ask' }, 'How many? Not clear from the page.', qty) : null),
      h('div', { class: 'worth' }, h('span', { class: 'label' }, price(e.price, e.currency, 7)), askQty ? null : h('span', { class: 'num' }, `×${e.qty}`)));
    return { e, box, qty, el };
  };
  const update = (r: ExtractResult) => {
    const before = rows.map((x) => x.e);
    const edits = followCart(before, rows.map((x) => ({ ticked: x.box.checked, qty: x.qty.value })), r.items, all.checked);
    const old = rows;
    // A row that shows the same as before keeps its element, and the cursor in it.
    const kept = new Set<Row>();
    rows = r.items.map((e, i) => {
      const same = old.find((o) => !kept.has(o) && JSON.stringify(o.e) === JSON.stringify(e) && o.box.checked === edits[i]!.ticked && o.qty.value === edits[i]!.qty);
      if (same) kept.add(same);
      return same ?? row(e, edits[i]!);
    });
    if (rows.length !== old.length || rows.some((x, i) => x !== old[i])) swap(list, ...rows.map((x) => x.el));
    list.hidden = !rows.length;
    count.textContent = `${rows.length} in this cart`;
    const incomplete = r.missing.some((m) => m.length);
    warn.hidden = !!rows.length && !incomplete;
    warn.textContent = rows.length ? 'Some rows have no name, price or link.' : 'This looks like a cart, but no products were found. You can report a problem.';
  };
  update(first);
  const ticked = () => rows.filter((r) => r.box.checked);
  const qtyOf = (r: Row) => (r.qty.value !== '' ? Number(r.qty.value) : r.e.qty);
  return {
    el: h('div', { class: 'view cart' }, warn, h('div', { class: 'all' }, h('label', { class: 'pick' }, all, count), sum), list),
    extra: [],
    more: 'notes',
    update,
    label: (to) => {
      // A sum that leaves something out would look like the whole price.
      const t: Record<string, number> = {};
      let whole = ticked().length > 0;
      for (const r of ticked()) {
        const n = qtyOf(r);
        if (r.e.price === null || !n) whole = false;
        else t[r.e.currency ?? ''] = Math.round(((t[r.e.currency ?? ''] ?? 0) + r.e.price * n) * 100) / 100;
      }
      sum.textContent = whole ? 'Total ' + Object.entries(t).map(([cur, v]) => money(v, cur || null)).join(' + ') : '';
      return ticked().length ? `Save ${ticked().length} ${to === undefined ? 'selected' : 'to ' + to}` : null;
    },
    picked: () => ticked().map((r) => ({ ...r.e, qty: qtyOf(r) })),
    check: () => {
      const open = ticked().find((r) => !((qtyOf(r) ?? 0) > 0));
      if (open) ask(`Fill in the quantity of "${open.e.name ?? 'this item'}"`, open.qty);
    },
  };
}

/** A page of orders. The popup only records what was bought; what that means for the list is decided on the page To sort. */
function ordersView(first: ExtractResult): View {
  /** on: where it is recorded already. null: nowhere. undefined: not known yet. */
  interface Row { e: Extracted; on: Found | null | undefined; off: boolean; el: HTMLElement; box: HTMLInputElement; qty: HTMLInputElement; draw(): void }
  let rows: Row[] = [], r = first, sub: { unsubscribe(): void } | undefined, turn = 0, problem = '', toSort = 0, /** The list of which something was just said. */ told: List | null = null, looking = Promise.resolve();
  /** Rows stay here when they leave the page: a shop can take one away and bring it back. */
  const known = new Map<string, Row>();
  /** The row as it is recorded: a typed quantity wins over the page. */
  const now = (x: Row): Extracted => (x.qty.value === '' ? x.e : { ...x.e, qty: Number(x.qty.value) });
  const free = (x: Row) => x.on === null && !!x.e.orderId;
  const ticked = () => rows.filter((x) => free(x) && !x.off), open = () => ticked().find((x) => !((now(x).qty ?? 0) > 0));

  function rowOf(e: Extracted): Row {
    const name = h('div', { class: 'name' }), help = h('div', { class: 'help' }), pic = h('span', { class: 'pic' }), cost = h('span', { class: 'label' }), num = h('span', { class: 'num' });
    const box = h('input', { type: 'checkbox', 'data-testid': 'row-checkbox', onchange: () => { x.off = !box.checked; draw(); changed(); } }) as HTMLInputElement;
    const qty = h('input', { class: 'field', type: 'number', min: 0, step: 'any', placeholder: 'Qty?', 'data-testid': 'row-qty', oninput: () => draw() }) as HTMLInputElement;
    const askQty = h('label', { class: 'ask' }, 'How many? Not clear from the page.', qty), note = h('div', { class: 'help state', 'data-testid': 'row-state' });
    // To sort again, or to its place on the page To sort. Never by a key that is held down, or the second click of a double click.
    const act = h('button', { type: 'button', class: 'btn secondary', 'data-testid': 'row-act', onkeydown: onePress, onclick: (ev: MouseEvent) => {
      if (ev.detail > 1 || !x.on?.purchase) return;
      if (canSortAgain(x.on)) again(x.on.list, x.on.purchase.id, x.on.gone); else openSort(x.on.list, x.on.purchase.id);
    } });
    let page = '';
    const x: Row = { e, on: undefined, off: allOff, box, qty, el: h('li', { 'data-testid': 'order-row' }, box, pic, h('div', { class: 'about' }, name, help, askQty, note, act), h('div', { class: 'worth' }, cost, num)), draw() {
      const e = x.e, json = JSON.stringify(e), old = !!x.on;
      if (json !== page) {
        page = json;
        name.textContent = name.title = e.name ?? 'No name';
        // How the order stands, unless it has simply arrived.
        help.textContent = [variantText(e.variants), e.seller, !e.orderDone && e.orderStatus].filter(Boolean).join(' · ');
        box.setAttribute('aria-label', `Record ${e.name ?? 'this row'}`);
        qty.setAttribute('aria-label', `Quantity of ${e.name ?? 'this row'}`);
        pic.replaceChildren(e.image ? h('img', { src: e.image, alt: '', onerror: (ev: Event) => (ev.target as HTMLElement).replaceWith(noPicture()) }) : noPicture());
        cost.replaceChildren(price(e.price, e.currency, 7));
      }
      askQty.hidden = old || !e.orderId || (e.qty !== null && qty.value === '');
      num.hidden = !askQty.hidden || e.qty === null;
      num.textContent = `×${e.qty}`;
      box.hidden = old;
      box.disabled = !free(x);
      box.checked = free(x) && !x.off;
      note.textContent = x.on ? stateText(x.on, list.id, several ? (id) => allLists.find((l) => l.id === id)?.name : undefined) : !e.orderId ? 'The page shows no order number, so this cannot be recorded.' : '';
      act.hidden = !x.on?.purchase;
      act.textContent = !x.on ? '' : canSortAgain(x.on) ? 'Sort again' : x.on.purchase?.state === 'to-sort' ? 'Sort now' : 'Show';
      hint(act, !x.on?.purchase ? null : canSortAgain(x.on) ? 'sort-again' : x.on.purchase.state === 'to-sort' ? null : 'show');
      act.setAttribute('aria-label', `${act.textContent} ${e.name ?? 'this row'}`);
    } };
    return x;
  }

  /** All were unticked by hand: what loads later is not ticked by itself either. */
  let allOff = false;
  const all = h('input', { type: 'checkbox', 'data-testid': 'all-rows', onchange: () => { allOff = !all.checked; for (const x of rows) x.off = allOff; draw(); changed(); } }) as HTMLInputElement;
  const count = h('span', {}), head = h('div', { class: 'all' }, h('label', { class: 'pick' }, all, count)), list_ = h('ul', { class: 'rows', 'aria-label': 'Not recorded yet', 'data-testid': 'fresh' });
  const doneText = h('span', {}), doneRows = h('ul', { class: 'rows' });
  const done = h('details', { class: 'done', 'data-testid': 'recorded' }, h('summary', { onkeydown: onePress }, icon('chevron'), doneText), doneRows);
  /** Sorted, and a line of it was found on no list: never folded away. */
  const goneText = h('b', {}), goneRows = h('ul', { class: 'rows' }), goneBox = h('section', { class: 'lost', 'aria-label': 'Sorted, but a line was not found', 'data-testid': 'line-gone' }, goneText, goneRows);
  const warn = h('div', { class: 'note', role: 'status', hidden: true, 'data-testid': 'orders-note' }), left = h('p', { class: 'help left', 'data-testid': 'left-out' });
  const place = (box: HTMLElement, mine: Row[]) => { if (mine.length !== box.children.length || mine.some((x, i) => x.el !== box.children[i])) swap(box, ...mine.map((x) => x.el)); };

  function draw() {
    const f = document.activeElement as HTMLElement | null, at = rows.some((x) => x.el.contains(f));
    for (const x of rows) x.draw();
    const fresh = rows.filter((x) => !x.on), lineGone = rows.filter((x) => x.on?.gone), old = rows.filter((x) => x.on && !x.on.gone), can = fresh.filter(free), n = ticked().length;
    place(list_, fresh);
    place(goneRows, lineGone);
    place(doneRows, old);
    goneText.textContent = `Sorted, but a line was not found: ${lineGone.length}`;
    goneBox.hidden = !lineGone.length;
    count.textContent = `${fresh.length} not recorded yet`;
    all.checked = n > 0 && n === can.length;
    all.indeterminate = n > 0 && n < can.length;
    all.disabled = !can.length;
    head.hidden = list_.hidden = !fresh.length;
    doneText.textContent = `Already recorded: ${old.length}`;
    done.hidden = !old.length;
    const says = [problem, ordersNote(rows.map((x) => x.e), fresh.map((x) => x.e), r.leftOut ?? 0)].filter(Boolean).join(' ');
    if (warn.textContent !== says) warn.textContent = says;
    warn.hidden = !says;
    left.textContent = `Left out: ${r.leftOut} order${r.leftOut === 1 ? '' : 's'}, cancelled, refunded or not paid.`;
    left.hidden = !r.leftOut;
    // When there is something new to record, that comes first.
    offerSort(told && (told.id !== list.id || toSort > 0) ? told : toSort > 0 && !fresh.length && !!rows.length ? list : null, told ? '' : `Nothing new here. ${toSort} to sort.`);
    // A row that was recorded in another window is folded away, with the cursor in it.
    if (at && f && !f.checkVisibility()) done.querySelector('summary')!.focus({ preventScroll: true });
    else if (at && document.activeElement === document.body) f!.focus({ preventScroll: true }); // it went to another part
  }
  /** Which rows are recorded, in all lists. */
  const look = () => (looking = reading(++turn));
  async function reading(mine: number): Promise<void> {
    const of = list.id, asked = rows;
    try {
      const [on, n] = await Promise.all([recordedRows(asked.map(now), r.site), countToSort(dbOf(of))]);
      if (mine !== turn) return looking; // the newer one knows better, and is what a recording waits for
      asked.forEach((x, i) => { x.on = on[i] ?? null; });
      toSort = n;
      problem = '';
    } catch (e) {
      if (mine !== turn) return;
      problem = 'Could not read what is recorded: ' + ((e as Error).message ?? e);
    }
    draw();
    refresh();
  }
  /** Put it back in To sort. Of the list this changes only what is left of the earlier sorting: that is taken back, and the row said so. */
  async function again(on: ListId, id: string, lines: number) {
    if (busy || gone) return;
    busy = true;
    lockSave(true);
    say('', '');
    try {
      const r = await sortAgain(on, id, lines), at = allLists.find((l) => l.id === on);
      if (r) { send({ type: 'sync', list: on, ids: r.ids }).catch(() => {}); told = at ?? null; }
      await look();
      if (r) say('ok', againText(r.kept, several ? at?.name : undefined)); else say('', 'Nothing was done, because this changed meanwhile. Look at the row again.');
      if (r) sorter.querySelector('button')!.focus({ preventScroll: true });
    } catch (e) { say('err', String((e as Error).message ?? e)); } finally { busy = false; }
    if (gone) return lost();
    refresh();
  }
  /** Again after each change in another window: a purchase or a line with its order that came or went. */
  const watch = () => {
    sub?.unsubscribe();
    const ids = new Set([...allLists.map((l) => l.id), ...(gone ? [] : [list.id])]);
    sub = liveQuery(() => Promise.all([...ids].map((id) => Promise.all([dbOf(id).purchases.toArray(), dbOf(id).items.count()])))).subscribe({ next: () => { look(); }, error: () => { look(); } });
  };
  const update = (next: ExtractResult) => {
    r = next;
    const keys = rowKeys(r.items);
    rows = r.items.map((e, i) => {
      let x = known.get(keys[i]!);
      if (!x) known.set(keys[i]!, (x = rowOf(e)));
      x.e = e;
      return x;
    });
    draw();
  };
  app.classList.add('only-rows'); // tags, project and notes belong to sorting
  update(first);
  watch();
  return {
    el: h('div', { class: 'view cart orders' }, warn, head, list_, goneBox, done, left),
    extra: [],
    more: '',
    update: (next) => { update(next); look(); refresh(); },
    picked: () => ticked().map(now),
    label: (to) => (open() || !ticked().length ? null : `Record ${ticked().length} purchase${ticked().length === 1 ? '' : 's'}${to === undefined ? '' : ' on ' + to}`),
    idle: () => {
      const x = open();
      return x ? 'Fill in how many: ' + short(x.e.name) : rows.some((x) => x.on === undefined) ? 'Reading your lists…' : rows.some(free) ? 'Nothing is ticked' : rows.some((x) => x.on?.gone) ? 'Nothing new to record' : 'Nothing to record';
    },
    check: () => {},
    async record(to, by) {
      // All rows, because two equal ones of an order are told apart by their place.
      const res = await recordPurchases(to.id, { site: r.site, rows: rows.map(now), ticked: rows.flatMap((x, i) => (free(x) && !x.off ? [i] : [])), adapterVersion: r.source, recordedBy: by });
      if (several) setCurrentList(to.id).catch(() => {});
      told = list.id === to.id ? to : null; // another one can have been chosen meanwhile
      await look();
      return recordedText(res, several ? to.name : undefined);
    },
    relist: (other) => { if (other) told = null; watch(); draw(); },
    quiet: () => { if (told) { told = null; draw(); } },
    end: () => { turn++; looking = Promise.resolve(); sub?.unsubscribe(); offerSort(null); app.classList.remove('only-rows'); },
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
const btn = h('button', { type: 'button', class: 'btn primary', 'data-testid': 'save', onclick: () => onSave({}, view.both && 'want') }, 'Save') as HTMLButtonElement;
const cartBtn = h('button', { type: 'button', class: 'btn primary', 'data-testid': 'save-in-cart', onclick: () => onSave({}, 'in-cart') }) as HTMLButtonElement;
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
    else offerMove(to, r.combined ? [] : r.done); // as after a save: the older line would go along
  } catch (e) {
    say('err', 'Could not finish: ' + ((e as Error).message ?? e) + ' Nothing is lost. Try again.');
    offerMove(on, ids);
  } finally { busy = false; }
  if (document.activeElement === document.body) mover.el.querySelector('button')!.focus({ preventScroll: true });
  if (edits !== at) lockSave(view.label() === null);
}
/** To the page To sort of this list, for what was recorded. text: said beside it, when the message above says nothing.
 *  The button gets the focus after recording, when Enter can still be held down: that must not press it. */
const sortText = h('span', {}), sorter = h('div', { class: 'sort-now', hidden: true, 'data-testid': 'sort-offer' }, sortText,
  h('button', { type: 'button', class: 'btn secondary', 'data-testid': 'sort-now', onkeydown: onePress, onclick: () => openSort(sortOn) }, 'Sort now'));
let sortOn: ListId;
function offerSort(on: List | null, text = '') { sorter.hidden = !on; if (on) sortOn = on.id; sortText.textContent = text; }
/** id: one purchase there. */
function openSort(on: ListId, id?: string) { browser.tabs.create({ url: browser.runtime.getURL('/list.html' as any) + (several ? listQuery(on) : '') + TO_SORT + (id ? '/' + id : '') }); }
const reported = h('p', { class: 'help', role: 'status', hidden: true });
const reportBtn = h('button', { type: 'button', class: 'btn ghost', 'data-testid': 'report', onclick: onReport }, 'Report a problem') as HTMLButtonElement;

/** The button names the list that a click on it saves to. */
function drawSave() {
  const to = several ? list.name : undefined, label = view.label(to);
  cartBtn.hidden = !view.both;
  if (view.both) for (const [b, status] of [[btn, 'want'], [cartBtn, 'in-cart']] as const) b.replaceChildren(icon(status), h('span', {}, 'Save as ' + STATUS_LABEL[status], to === undefined ? null : h('small', {}, ' to ' + to)));
  else btn.textContent = label ?? view.idle?.() ?? (to === undefined ? 'Save 0 selected' : 'Save 0 to ' + to);
  hint(btn, view.both ? 'save-want' : view.record && label ? 'record' : null);
  hint(cartBtn, view.both ? 'save-in-cart' : null);
  return label;
}

/** The view was drawn again by itself, so a message about the last save stays. */
function refresh() {
  const label = drawSave();
  if (!busy && !gone) lockSave(label === null);
}

/** A field changed. An open question was about the fields as they were (with another project the same answer could change a line that was never shown),
 *  and "Saved" was about the choice that was saved. */
function changed() {
  edits++;
  const label = drawSave();
  if (busy) return;
  if (gone) return lost();
  lockSave(label === null);
  msg.className = '';
  msg.replaceChildren();
  offerMove(list, []);
  view.quiet?.();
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

/** status: which button of one product. A cart and its rows need none. */
async function onSave(answers: Answers, status?: Status) {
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
    const now = [result, view.picked(), readMeta()] as const, { record } = view;
    const name = await getYourName();
    const res = !name ? null : record ? { text: await record(to, name), fresh: [] } : await save(to, ...now, status, answers, name);
    if (!res) msg.replaceChildren(h('p', { class: 'err' }, 'Your name is missing.'), nameBox());
    else if ('text' in res) { msg.className = 'ok'; msg.textContent = res.text; offerMove(to, res.fresh); if (edits === at && !record) return; }
    else if (edits !== at) msg.textContent = 'Something changed while saving, and nothing is saved yet. Save again.';
    else msg.replaceChildren(duplicateBox(to, res, (a) => onSave({ ...answers, ...a }, status)));
    // The question itself and not its first answer: Enter that is still held down from the save must not choose one.
    (msg.querySelector<HTMLElement>('.dup') ?? (record ? sorter : msg).querySelector('button'))?.focus({ preventScroll: true });
  } catch (e) { msg.className = 'err'; msg.textContent = String((e as Error).message ?? e); } finally { busy = false; }
  if (gone) return lost();
  // While the question is open its own buttons save.
  lockSave(view.label() === null || !!msg.querySelector('[data-testid=duplicate]'));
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

/** What a question or "Saved" is about. A price that ticks must not take an open question away. */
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
  view?.end?.();
  view = { cart: cartView, orders: ordersView, item: itemView }[r.mode](r);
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
  allLists = lists;
  document.body.classList.toggle('many', several);
  wear(list);
  band.set(lists, list);
  band.show(several && ready);
  view?.relist?.(false);
  if (ready) drawSave();
  if (ready && gone && !busy) lost();
}
/** Tags and projects belong to a list, and an open question is about one. What was read from the page, the quantity and the notes stay. */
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
  view?.relist?.(true);
  // Read the shared list now: a line that someone else has bought meanwhile must not get this save added to it.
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
    app.replaceChildren(failedBox, page, metaFields(), more, h('div', { class: 'actions' }, h('div', { class: 'told' }, msg, sorter, mover.el), h('div', { class: 'saves' }, btn, cartBtn), reportBtn, reported));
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
