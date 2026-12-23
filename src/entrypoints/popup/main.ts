import type { Adapter } from '@/lib/adapter-schema';
import { bundled, loadAdapters } from '@/lib/adapters';
import { db, getYourName, saveItems, type Answer, type Duplicate } from '@/lib/db';
import { failedText, siteOf, sourceLabel, type ExtractResult } from '@/lib/extract';
import { emptyExtracted, type Extracted } from '@/lib/extracted';
import { toItem } from '@/lib/merge';
import { send } from '@/lib/messages';
import { reportFiles } from '@/lib/report';
import { variantText } from '@/lib/variants';
import { picker } from '@/ui/picker';
import { facets, STATUS_LABEL } from '@/ui/logic';
import { followCart, followVariants, onlyAddressChanged, pageMark, sameProduct, type RowEdit, type VariantRow } from './follow';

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
  browser.tabs.create({ url: browser.runtime.getURL('/list.html' as any) });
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
async function readPage(tabId: number): Promise<ExtractResult> {
  const r = await run(tabId, (adapters: Adapter[], own: Adapter[]) => (globalThis as any).__opencart.extract(adapters, own) as Promise<ExtractResult>, await loadAdapters().catch(() => bundled), bundled);
  if (!r) throw new Error('the page gave no answer'); // Chrome gives null for an error in the page
  return r;
}

/** Replaces the children without taking the cursor out of a field that stays. */
function swap(parent: HTMLElement, ...kids: (Node | string)[]) {
  const f = document.activeElement as HTMLElement | null;
  parent.replaceChildren(...kids);
  if (f && parent.contains(f)) f.focus();
}

/** The tags and projects on the list, read again each time a menu opens. */
let known = { tags: [] as string[], projects: [] as string[] };
const loadKnown = async () => { known = facets(await db.items.toArray()); };
/** The list may have changed since the popup opened (or the page is slow): read again, then redraw the open menu. */
const reload = (p: () => ReturnType<typeof picker>) => void loadKnown().then(() => p().refresh()).catch(() => {});
let tagsPick: ReturnType<typeof picker>, projectPick: ReturnType<typeof picker>;

/** The shopper's own data. One set of fields for the whole time the popup is open: it stays when the product on the page changes. */
function metaFields() {
  loadKnown().catch(() => {});
  tagsPick = picker({ kind: 'tags', multi: true, create: true, label: 'Tags', caption: 'Tags', testid: 'tags', placeholder: 'desk, kitchen', options: () => known.tags, onOpen: () => reload(() => tagsPick) });
  projectPick = picker({ kind: 'projects', multi: false, create: true, label: 'Project', caption: 'Project', testid: 'project', options: () => known.projects, onOpen: () => reload(() => projectPick) });
  return h('div', { class: 'own' }, tagsPick.el, projectPick.el,
    h('label', {}, h('span', {}, 'Notes'), h('textarea', { id: 'notes', 'data-testid': 'notes', rows: 2 })),
  );
}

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
  h('strong', {}, 'First, your name'),
  h('p', {}, 'OpenCart saves it with your items. So others see who added an item, and whose account got which price. You enter it only once.'),
  h('button', { type: 'button', class: 'primary', 'data-testid': 'enter-name', onclick: openWelcome }, 'Enter your name'));

/** Without a name nothing can be saved: ask for it, and go on when it is there. */
async function named() {
  const entered = new Promise<void>((done) => browser.storage.onChanged.addListener((changes) => { if (changes.yourName?.newValue) done(); }));
  if (await getYourName()) return;
  app.replaceChildren(nameBox());
  await entered;
  app.replaceChildren(h('p', { class: 'muted' }, 'Reading page…'));
}

type Answers = Record<string, Answer>;

/** The message to show, or the products that are already on the list: then nothing was saved yet. */
async function save(r: ExtractResult, picked: Extracted[], answers: Answers, addedBy: string): Promise<string | Duplicate[]> {
  const meta = readMeta();
  const items = picked.map((e) => toItem(e, { site: r.site, capturedFrom: r.mode, adapterVersion: r.source, addedBy, ...meta }));
  const { saved, duplicates } = await saveItems(items, answers);
  if (duplicates.length) return duplicates;
  send({ type: 'sync', ids: saved.map((x) => x.item.id) }).catch(() => {});
  const merged = saved.filter((x) => x.merged).length;
  return `Saved ${saved.length}${merged ? ` (${merged} merged with existing)` : ''}`;
}

const ALL: Record<Answer, string> = { add: 'Add all', replace: 'Replace all', separate: 'All as new lines' };
function outcome(a: Answer, { existing: { qty: old }, fresh: { qty } }: Duplicate): string {
  if (a === 'add') return `Add: ${old} + ${qty} = ${+(old + qty).toFixed(3)}`;
  if (a === 'replace') return old === qty ? `Replace: stays ${qty}` : `Replace: ${old} becomes ${qty}`;
  return `New line: ${qty}`;
}

/** What is already on the list, what each answer will give, and one answer for all of it or one per product. */
function duplicateBox(dups: Duplicate[], answer: (a: Answers) => void) {
  const about = ({ existing: x, fresh }: Duplicate) => [
    h('strong', { class: 'name' }, x.name),
    variantText(x.variants) ? h('p', {}, variantText(x.variants)) : null,
    h('p', {}, `On the list: ${x.qty} · ${x.project ?? 'no project'} · ${STATUS_LABEL[x.status]}. This page: ${fresh.qty}.`),
  ];
  const box = (...kids: (Node | null)[]) => h('div', { class: 'warn dup', role: 'group', 'aria-label': 'Already on the list', 'data-testid': 'duplicate' }, ...kids);
  const buttons = (label: (a: Answer) => string) => h('div', { class: 'answers' }, ...(Object.keys(ALL) as Answer[]).filter((a) => dups.every((d) => d.answers.includes(a))).map((a) =>
    h('button', { type: 'button', 'data-testid': 'dup-' + a, onclick: () => answer(Object.fromEntries(dups.map((d) => [d.productKey, a]))) }, label(a))));
  if (dups.length === 1) return box(h('p', {}, 'Already on the list. Nothing is saved yet.'), ...about(dups[0]!), buttons((a) => outcome(a, dups[0]!)));

  const chosen: Answers = {};
  const go = h('button', { type: 'button', class: 'primary', disabled: true, 'data-testid': 'dup-save', onclick: () => answer(chosen) }, 'Save with these answers') as HTMLButtonElement;
  return box(
    h('p', {}, `Already on the list: ${dups.length} products. Nothing is saved yet.`),
    buttons((a) => ALL[a]),
    h('p', { class: 'muted' }, 'Or answer for each:'),
    ...dups.map((d, i) => h('fieldset', { 'data-testid': 'dup-row', 'aria-label': d.existing.name }, ...about(d),
      ...d.answers.map((a) => h('label', { class: 'pick' },
        h('input', { type: 'radio', name: 'dup' + i, 'data-testid': 'dup-row-' + a, onchange: () => { chosen[d.productKey] = a; go.disabled = Object.keys(chosen).length < dups.length; } }), outcome(a, d))))),
    go,
  );
}

/** The fields of one product, or the rows of a cart. */
interface View {
  el: HTMLElement;
  /** Show a new read of the same page: everything the shopper did not edit. */
  update(r: ExtractResult): void;
  /** What Save would store now. */
  picked(): Extracted[];
  /** The label of Save; null when there is nothing to save. */
  label(): string | null;
  /** Throws when something has to be filled in first, with the cursor there. */
  check(): void;
}

const missingBox = () => h('div', { class: 'warn', hidden: true });
function ask(message: string, field: HTMLElement | null | undefined): never {
  field?.focus();
  throw new Error(message);
}

function itemView(first: ExtractResult): View {
  let e = first.items[0]!;
  const edited = new Set<string>();
  const FIELDS = [['name', 'Name', 'text'], ['price', 'Price', 'number'], ['currency', 'Currency', 'text'], ['qty', 'Qty', 'number'], ['seller', 'Store', 'text'], ['url', 'URL', 'text']] as const;
  const input = {} as Record<(typeof FIELDS)[number][0], HTMLInputElement>;
  const label = {} as Record<(typeof FIELDS)[number][0], HTMLElement>;
  for (const [id, text, type] of FIELDS) {
    input[id] = h('input', { id: 'f-' + id, 'data-testid': 'field-' + id, type, step: type === 'number' ? 'any' : null, oninput: () => { edited.add(id); hint(); } }) as HTMLInputElement;
    label[id] = h('label', {}, h('span', {}, text), input[id]);
  }
  input.qty.required = true;
  input.qty.min = '0';
  input.qty.setAttribute('aria-describedby', 'qty-hint');
  const qtyHint = h('p', { id: 'qty-hint', class: 'ask', 'data-testid': 'qty-hint' }, 'How many? The quantity is not clear from the page.');
  const hint = () => { qtyHint.hidden = input.qty.value !== ''; };

  let rows: VariantRow[] = [];
  const removed = new Set<string>();
  const list = h('div', { class: 'variants' });
  const addBtn = h('button', { type: 'button', class: 'small', 'data-testid': 'variant-add', onclick: () => {
    const row: VariantRow = { name: '', value: '', from: null, typed: true };
    rows.push(row);
    drawRows();
    nodes.get(row)!.name.focus();
    changed();
  } }, 'Add variant');
  const nodes = new Map<VariantRow, { el: HTMLElement; name: HTMLInputElement; value: HTMLInputElement }>();
  function rowNodes(row: VariantRow) {
    const box = (k: 'name' | 'value', placeholder: string) => h('input', { type: 'text', 'data-testid': 'variant-' + k, placeholder, 'aria-label': k === 'name' ? 'Variant name' : 'Variant choice',
      oninput: (ev: Event) => { row[k] = (ev.target as HTMLInputElement).value; row.typed = true; } }) as HTMLInputElement;
    const name = box('name', 'Size'), value = box('value', 'Choice');
    const el = h('div', { class: 'variant', 'data-testid': 'variant-row' }, name, value, h('button', { type: 'button', class: 'small', 'aria-label': 'Remove this variant', title: 'Remove', 'data-testid': 'variant-remove', onclick: () => {
      if (row.from) removed.add(row.from);
      rows = rows.filter((o) => o !== row);
      drawRows();
      addBtn.focus();
      changed();
    } }, '×'));
    return { el, name, value };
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
  }

  const img = h('img', { class: 'thumb', alt: '', onerror: () => { img.hidden = true; } }) as HTMLImageElement;
  const warn = missingBox();
  const specs = h('details', { class: 'specs', 'data-testid': 'specs' }, h('summary', {}), h('dl', { class: 'pairs' }));

  const update = (r: ExtractResult) => {
    e = r.items[0]!;
    for (const [id] of FIELDS) {
      const v = String(e[id] ?? '');
      if (!edited.has(id) && input[id].value !== v) input[id].value = v;
    }
    hint();
    rows = followVariants(rows, removed, e.variants);
    drawRows();
    if (!e.image) { img.hidden = true; img.removeAttribute('src'); }
    else if (img.getAttribute('src') !== e.image) { img.hidden = false; img.src = e.image; }
    const missing = r.missing[0] ?? [];
    warn.hidden = !missing.length;
    warn.textContent = `Could not find: ${missing.join(', ')}. Fill it in, or report the page so the adapter gets fixed.`;
    const pairs = Object.entries(e.specs);
    specs.hidden = !pairs.length;
    specs.firstElementChild!.textContent = `Specs (${pairs.length})`;
    specs.lastElementChild!.replaceChildren(...pairs.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
  };
  update(first);

  const text = (id: keyof typeof input) => input[id].value.trim() || null;
  const num = (id: keyof typeof input) => (text(id) === null ? null : Number(text(id)));
  return {
    el: h('div', { class: 'view' }, warn, h('div', {}, img, label.name), h('div', { class: 'row2' }, label.price, label.currency, label.qty), qtyHint,
      h('fieldset', { 'data-testid': 'field-variants' }, h('legend', {}, 'Variants'), list, addBtn),
      label.seller, label.url, specs),
    update,
    label: () => 'Save item',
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
  const count = h('span', {}), list = h('ul', { class: 'rows' }), warn = missingBox();
  const row = (e: Extracted, edit: RowEdit): Row => {
    const box = h('input', { type: 'checkbox', checked: edit.ticked, 'data-testid': 'row-checkbox', 'aria-label': `Save ${e.name ?? 'this row'}` }) as HTMLInputElement;
    const qty = h('input', { type: 'number', min: 0, step: 'any', value: edit.qty, placeholder: 'Qty?', 'aria-label': `Quantity of ${e.name ?? 'this row'}`, 'data-testid': 'row-qty' }) as HTMLInputElement;
    // The shopper fills in a quantity only where the page shows none, or did so before the page showed one.
    const askQty = e.qty === null || edit.qty !== '';
    const el = h('li', { 'data-testid': 'cart-row' }, box, e.image ? h('img', { src: e.image, alt: '', onerror: (ev: Event) => { (ev.target as HTMLElement).style.visibility = 'hidden'; } }) : h('span'),
      h('div', {}, h('div', { class: 'name' }, e.name ?? '(no name)'),
        h('div', { class: 'muted' }, [variantText(e.variants), askQty ? null : `qty ${e.qty}`, e.price !== null ? `${e.price} ${e.currency ?? ''}`.trim() : null, e.seller].filter(Boolean).join(' · ')),
        askQty ? h('label', { class: 'ask' }, 'How many? Not clear from the page.', qty) : null));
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
    count.textContent = `${rows.length} cart rows`;
    const incomplete = r.missing.some((m) => m.length);
    warn.hidden = !!rows.length && !incomplete;
    warn.textContent = rows.length ? 'Some rows are missing name, price or url.' : 'This looks like a cart page, but no rows were found.';
  };
  update(first);
  const ticked = () => rows.filter((r) => r.box.checked);
  const qtyOf = (r: Row) => (r.qty.value !== '' ? Number(r.qty.value) : r.e.qty);
  return {
    el: h('div', { class: 'view' }, h('label', { class: 'pick' }, all, count), list, warn),
    update,
    label: () => (ticked().length ? `Save ${ticked().length} selected` : null),
    picked: () => ticked().map((r) => ({ ...r.e, qty: qtyOf(r) })),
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
const failedBox = h('p', { class: 'warn', role: 'status', hidden: true, 'data-testid': 'reader-failed' });
const msg = h('div', { 'data-testid': 'status', role: 'status' });
const btn = h('button', { type: 'button', class: 'primary', 'data-testid': 'save', onclick: () => onSave({}) }, 'Save') as HTMLButtonElement;
const reported = h('p', { class: 'muted', role: 'status', hidden: true });
const reportBtn = h('button', { type: 'button', 'data-testid': 'report', onclick: onReport }, 'Report extraction') as HTMLButtonElement;

/** A field changed. An open question was about the fields as they were (with another project the same answer could change a line that was never shown),
 *  and "Saved" was about the choice that was saved. */
function changed() {
  edits++;
  const label = view.label();
  btn.textContent = label ?? 'Save 0 selected';
  if (busy) return;
  btn.disabled = label === null;
  msg.className = '';
  msg.replaceChildren();
}

async function onSave(answers: Answers) {
  if (busy) return;
  busy = btn.disabled = true;
  msg.className = '';
  msg.replaceChildren();
  const at = edits;
  try {
    view.check();
    const name = await getYourName();
    const res = name ? await save(result, view.picked(), answers, name) : null;
    if (!res) msg.replaceChildren(nameBox());
    else if (typeof res === 'string') { msg.className = 'ok'; msg.textContent = res; if (edits === at) return; }
    else if (edits !== at) msg.textContent = 'Something changed while saving, and nothing is saved yet. Save again.';
    else msg.replaceChildren(duplicateBox(res, (a) => onSave({ ...answers, ...a })));
    msg.querySelector<HTMLElement>('[role=group]')?.scrollIntoView({ block: 'nearest' });
    msg.querySelector('button')?.focus({ preventScroll: true });
  } catch (e) { msg.className = 'err'; msg.textContent = String((e as Error).message ?? e); } finally { busy = false; }
  // While the question is open its own buttons save.
  btn.disabled = view.label() === null || !!msg.querySelector('[data-testid=duplicate]');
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
const essence = () => JSON.stringify(view.picked().map((e) => [e.productId, e.name, e.variants, e.qty]));

/** Show a read of the page: the first one, a changed choice, or another product. */
function show(r: ExtractResult) {
  const json = JSON.stringify(r);
  if (json === shown) return;
  shown = json;
  document.getElementById('source')!.textContent = sourceLabel(r);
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
  view = (r.mode === 'cart' ? cartView : itemView)(r);
  page.replaceChildren(view.el);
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

(async () => {
  // Read the shared list now: a line that someone else has bought meanwhile must not get this save added to it.
  send({ type: 'sync', maxAge: 10_000 }).catch(() => {});
  const tab = targetTab(); // now: it can be another tab after the name was entered
  tab.catch(() => {});
  await named();
  try {
    tabId = await tab;
    const mark = await inPage(tabId, pageMark);
    const r = await readPage(tabId);
    app.replaceChildren(failedBox, page, metaFields(), msg, h('div', { class: 'actions' }, btn, reportBtn), reported);
    app.addEventListener('input', (ev) => { if (!msg.contains(ev.target as Node)) changed(); });
    show(r);
    follow(mark);
  } catch (e) {
    const error = String((e as Error).message ?? e);
    app.replaceChildren(h('p', { class: 'err', 'data-testid': 'error' }, `Can't read this page: ${error}`));
    // A shop page can still be reported; Chrome's own pages cannot.
    const url = (await browser.tabs.get(tabId).catch(() => null))?.url ?? '';
    if (!/^https?:/.test(url)) return;
    result = { mode: 'item', site: siteOf(url), pageUrl: url, source: 'none', verified: true, items: [emptyExtracted()], missing: [[]], failed: [{ source: 'popup', error }] };
    app.append(h('div', { class: 'actions' }, reportBtn), reported);
  }
})();
