import { getConfig, settleClash } from '../sinks/notion';
import { dbOf, deleteItems, REMOVED, type OpenCartDB } from './db';
import { emptyExtracted, type Extracted } from './extracted';
import { getLists, known, locked, type ListId } from './lists';
import { hasOwnId, isOpen, looksLike, priceSeen, productKey, toItem, web } from './merge';
import type { Item, PricePoint, Status, Variant } from './schema';

// What was bought, as the shop's page of orders shows it, until a person says what it means for the list. Recording a purchase changes no line, and
// nothing here decides that a purchase and a line belong together: it suggests, and only confirmPurchases, called by a click, writes.

/** One product row of one order. */
export interface Purchase {
  id: string;
  site: string;
  orderId: string;
  /** The same product and choice can be in one order more than once: 0 for the first of these rows, 1 for the second. */
  row: number;
  /** Both null when the page gave no certain id. Nothing is made up. */
  productId: string | null;
  productKey: string | null;
  /** '' when the page gave none, as is the link. */
  name: string;
  variants: Variant[];
  url: string;
  image: string | null;
  seller: string | null;
  qty: number;
  price: number | null;
  currency: string | null;
  /** The words of the shop. */
  orderStatus?: string;
  /** The last delivery event: the order was placed at this time or before it. */
  orderSeen?: string;
  recordedAt: string;
  recordedBy: string;
  /** ExtractResult.source, for the lines this makes. */
  adapterVersion: string;
  state: 'to-sort' | 'sorted' | 'ignored';
  /** When it was sorted or ignored. */
  decidedAt?: string;
  /** Sorted: what was done, one for each part. */
  done?: Done[];
  /** Lines that it was put on before Undo and that may be of another product: a backup can bring them back with this order. */
  before?: string[];
}

/** split: a new Bought line with a part of an open or dropped one. became: the line itself was marked as bought. added: it was Bought already and only got the order. new: a line of its own. */
export type Done = { /** The Bought line. */ line: string; qty: number } & (
  | { how: 'split'; /** The line it was taken from. */ from: string; was: Was }
  | { how: 'became'; was: Was }
  | { how: 'added' }
  | { how: 'new' }
);
/** The open or dropped line before, for Undo. */
type Was = Pick<Item, 'status' | 'qty' | 'price' | 'priceBy' | 'currency' | 'originalPrice'> & { /** What confirming added to the price history. */ point?: PricePoint };

// ---- Is it the same product?

type Product = Pick<Purchase, 'site' | 'productKey' | 'variants' | 'seller'> & { name: string | null };
const ofLine = (l: Item): Product => ({ ...l, productKey: hasOwnId(l.productId) ? l.productKey : null });
const certain = (a: Product, b: Product) => a.site === b.site && a.productKey !== null && a.productKey === b.productKey;
const unsure = (a: Product, b: Product) => a.site === b.site && (a.productKey === null || b.productKey === null) && looksLike(a, b);
/** The same row read twice: the page can have named its product only one of the two times. */
const sameRow = (a: Product, b: Product) => certain(a, b) || unsure(a, b);

/** The product of this purchase, with any choice. */
const isProduct = (at: Product, productId: string | null, p: Purchase) => sameRow(at, p) || (at.site === p.site && p.productId !== null && productId === p.productId);

const round = (n: number) => +n.toFixed(3);

// ---- Recording

interface Known { list: ListId; purchases: Purchase[]; /** Those with one of the orders. */ lines: Item[]; /** Ids of the lines that sorting these purchases made or changed, and that are still here. */ here: Set<string> }
async function readKnown(db: OpenCartDB, orders: string[]): Promise<Known> {
  const has = new Set(orders), purchases = await db.purchases.where('orderId').anyOf([...has]).toArray();
  const made = await db.items.bulkGet(purchases.flatMap((p) => (p.done ?? []).map((d) => d.line)));
  return { list: db.list, purchases, lines: await db.items.filter((l) => !!l.orders?.some((o) => has.has(o.id))).toArray(), here: new Set(made.flatMap((l) => l?.id ?? [])) };
}
const ordersOf = (rows: Extracted[]) => rows.flatMap((r) => r.orderId || []);
const readLists = async (orders: string[], except?: ListId) => {
  const out: Known[] = [];
  for (const { id } of await getLists()) if (id !== except) out.push(await readKnown(dbOf(id), orders));
  return out;
};

type PageRow = Product & Pick<Purchase, 'productId' | 'row'> & { orderId?: string; qty: number | null };
function pageRows(rows: Extracted[], site: string): PageRow[] {
  const out: PageRow[] = [];
  for (const { name, variants, seller, qty, orderId, productId: id } of rows) {
    const productId = id && hasOwnId(id) ? id : null;
    const r = { site, name, variants, seller, qty, orderId, productId, productKey: productId && productKey(site, productId, variants), row: 0 };
    r.row = out.filter((x) => x.orderId === orderId && sameRow(x, r)).length;
    out.push(r);
  }
  return out;
}

/** Where a row of a page of orders is recorded, and what became of it. */
export interface Found {
  list: ListId;
  /** undefined: only the order number on a line tells of it, as after a backup was imported. */
  purchase?: Purchase;
  /** Sorted: so many of its lines were found on no list. Deleted, or moved to another list by another computer: the order number does not come along through Notion. */
  gone: number;
  /** Sorted: other lists where its lines are now, when they are not on this one. */
  moved: ListId[];
}

/** What became of each purchase. notes: the orders on lines that are of none of them. */
function trace(lists: Known[]) {
  const notes = lists.flatMap(({ list, lines }) => lines.flatMap((l) => l.orders!.map((o) => ({ list, line: l.id, productId: hasOwnId(l.productId) ? l.productId : null, at: ofLine(l), orderId: o.id, qty: o.qty, row: -1 }))));
  // The order that sorting put on a line is the purchase itself, not another row. In each list one, because a line can have been copied or moved.
  type Note = (typeof notes)[number];
  const isOf = (n: Note, p: Purchase) => isProduct(n.at, n.productId, p);
  /** What sorting did, with the lists where that line is. */
  const parts = lists.flatMap(({ list, purchases, here }) => purchases.flatMap((p) => (p.done ?? []).map((d) => ({ p, d, on: new Set(here.has(d.line) ? [list] : []), noted: new Set<ListId>() }))));
  const mayBe = (n: Note, { p, d }: (typeof parts)[number]) => n.orderId === p.orderId && n.qty === d.qty;
  /** Taken by a purchase whose own line is there: a copy of that line, or the line of another purchase. */
  const copies: Note[] = [];
  // First the lines themselves, for all: a purchase whose line is gone must not take the line of an equal one. Then one line for each part that has none:
  // it was moved. What is left are copies.
  for (const step of ['itself', 'moved', 'copy'] as const) for (const x of parts) for (const { list } of lists) {
    if (x.noted.has(list) || (step === 'moved' && x.on.size)) continue;
    const at = notes.findIndex((n) => n.list === list && mayBe(n, x) && (step === 'itself' ? n.line === x.d.line : isOf(n, x.p)));
    if (at < 0) continue;
    const [n] = notes.splice(at, 1);
    if (step === 'copy') copies.push(n!);
    x.noted.add(list);
    x.on.add(list);
  }
  // Put on a line of another product or another shop, and moved since: such a line may be it, so it is not called gone. A line that sorting made is of its product.
  const all = lists.flatMap((k) => k.purchases);
  for (const x of parts) if (!x.on.size) for (const n of [...notes, ...copies]) if (mayBe(n, x) && (x.d.how !== 'new' || !all.some((p) => p.orderId === n.orderId && isOf(n, p)))) x.on.add(n.list);

  const foundOf = (list: ListId, purchase: Purchase): Found => {
    const mine = parts.filter((x) => x.p === purchase);
    return { list, purchase, gone: mine.filter((x) => !x.on.size).length, moved: [...new Set(mine.flatMap((x) => (x.on.has(list) ? [] : [...x.on])))] };
  };
  return { notes, foundOf };
}

/** For each row where it is recorded: as a purchase in any state, or as an order on a line. */
function whereRecorded(rows: PageRow[], lists: Known[]): (Found | undefined)[] {
  const { notes, foundOf } = trace(lists);
  const left = [...lists.flatMap(({ list, purchases }) => purchases.map((p) => ({ found: foundOf(list, p), productId: p.productId, at: p as Product, orderId: p.orderId, qty: p.qty, row: p.row }))),
    ...notes.map((n) => ({ ...n, found: { list: n.list, gone: 0, moved: [] } as Found }))];
  const out: (Found | undefined)[] = rows.map(() => undefined);
  type Fits = (r: PageRow, e: (typeof left)[number]) => boolean;
  const alone = (r: PageRow) => rows.filter((x) => x.orderId === r.orderId && x.productId === r.productId).length === 1;
  // Each entry counts for one row, the best fit first: when a part of the order was cancelled since, rows and quantities are not what they were.
  const steps: Fits[] = [
    (r, e) => sameRow(r, e.at) && r.qty === e.qty && r.row === e.row,
    (r, e) => sameRow(r, e.at) && r.qty === e.qty,
    (r, e) => sameRow(r, e.at),
    // Put on a line with another choice, or none.
    (r, e) => e.row < 0 && r.productId !== null && r.productId === e.productId && r.site === e.at.site && alone(r),
  ];
  for (const fits of steps) rows.forEach((r, i) => {
    const at = r.orderId && !out[i] ? left.findIndex((e) => e.orderId === r.orderId && fits(r, e)) : -1;
    if (at >= 0) out[i] = left.splice(at, 1)[0]!.found;
  });
  return out;
}

/** For each row of a page of orders where it is recorded already, whatever became of it there. undefined: it can be recorded. */
export async function recordedRows(rows: Extracted[], site: string): Promise<(Found | undefined)[]> {
  const lists = await readLists(ordersOf(rows)); // before the keys below: opening a list loads the adapters
  return whereRecorded(pageRows(rows, site), lists);
}

export interface ToRecord {
  site: string;
  /** All rows of the page, also those that are not ticked: they tell two equal rows of one order apart. */
  rows: Extracted[];
  /** Which of them, by their place in rows. */
  ticked: number[];
  /** ExtractResult.source */
  adapterVersion: string;
  recordedBy: string;
}
/** already: ticked, but recorded meanwhile. toSort: how many wait on this list now. */
export interface Recorded { recorded: number; already: number; toSort: number }

export const countToSort = (db: OpenCartDB): Promise<number> => db.purchases.where('state').equals('to-sort').count();

/** Whoever puts something on a list does it in turn, and never on a list that is being removed. settleClash: see moveItems. */
const on = <T>(list: ListId, fn: (db: OpenCartDB) => Promise<T>): Promise<T> => settleClash().then(() => locked('items', async () => fn(dbOf(await known(list)))));

/** Keep the ticked rows as purchases to sort. All or none; throws when one has no quantity or no order number. No line changes. */
export const recordPurchases = (list: ListId, o: ToRecord): Promise<Recorded> => on(list, async (db) => {
  const others = await readLists(ordersOf(o.rows), list); // a transaction holds one database; the lock keeps the others as they are
  return db.transaction('rw', db.items, db.purchases, async () => {
    const rows = pageRows(o.rows, o.site), there = whereRecorded(rows, [await readKnown(db, ordersOf(o.rows)), ...others]), ticked = [...new Set(o.ticked)];
    const fresh = ticked.filter((i) => !there[i]).map((i) => toPurchase(o.rows[i]!, rows[i]!, o));
    await db.purchases.bulkAdd(fresh);
    return { recorded: fresh.length, already: ticked.length - fresh.length, toSort: await countToSort(db) };
  });
});

/** Only the named values: the page knows more, such as who delivered it. */
function toPurchase(e: Extracted, r: PageRow, o: ToRecord): Purchase {
  const what = `"${e.name ?? 'this item'}"`;
  if (!e.orderId) throw new Error(`${what} has no order number, so it cannot be recorded.`);
  if (e.qty === null || !(e.qty > 0 && e.qty < Infinity)) throw new Error(`Fill in the quantity of ${what}`);
  return {
    id: crypto.randomUUID(), site: o.site, orderId: e.orderId, row: r.row, productId: r.productId, productKey: r.productKey,
    name: e.name ?? '', variants: e.variants.map(({ name, value }) => ({ name, value })), url: web(e.url) ?? '', image: web(e.image ?? e.images[0] ?? null), seller: e.seller,
    qty: e.qty, price: e.price, currency: e.currency, ...(e.orderStatus && { orderStatus: e.orderStatus }), ...(e.orderSeen && { orderSeen: e.orderSeen }),
    recordedAt: new Date().toISOString(), recordedBy: o.recordedBy, adapterVersion: o.adapterVersion, state: 'to-sort',
  };
}

// ---- Suggestions

/** Why a line may be meant, the best first. Stored nowhere yet, but keep the names: later a person can say which of them need no sorting.
 *  same-…: the same product and choice, by the status of the line; Bought only when it has no order. no-choice: the same product, and one of the two
 *  names no choice. looks-alike: one of the two has no certain id, and name, choice and seller fit. */
export const REASONS = ['same-in-cart', 'same-want', 'same-bought', 'same-dropped', 'no-choice', 'other-choice', 'looks-alike'] as const;
export type Reason = (typeof REASONS)[number];
export interface Suggestion {
  line: Item;
  reason: Reason;
  /** The line was added to the list after this order had arrived. */
  newer: boolean;
  /** How many the rows above leave of it. */
  left: number;
}
/** A part of a purchase. line: the line as it was shown. null: a separate purchase, with its own project and tags. */
export type Part = { qty: number } & ({ line: Item } | { line: null; project: string | null; tags: string[] });
export interface PurchaseMatch {
  suggestions: Suggestion[];
  /** What was chosen, or filled in. Empty: nothing is chosen. */
  parts: Part[];
  /** Filled in here, and not confirmed by anyone. */
  filled: boolean;
  /** Nothing is filled in because this purchase, in a row above, takes the line. */
  taken?: string;
}

const BEST: Status[] = ['in-cart', 'want', 'bought', 'dropped'];
function reasonOf(p: Purchase, l: Item): Reason | undefined {
  if (l.status === 'bought' && l.orders?.length) return;
  const at = ofLine(l);
  if (certain(p, at)) return `same-${l.status}`;
  if (unsure(p, at)) return 'looks-alike';
  if (p.site !== l.site || p.productId === null || p.productId !== l.productId) return;
  return p.variants.length && l.variants.length ? 'other-choice' : 'no-choice';
}

/** What each purchase may mean, in the order in which they are shown: a row can use up what the next one would have had. lines: the whole list.
 *  chosen: by purchase what the person chose, also [] for nothing. It changes nothing; confirmPurchases does. */
export function matchPurchases(lines: Item[], purchases: Purchase[], chosen: Record<string, Part[]> = {}): PurchaseMatch[] {
  const left = new Map(lines.map((l) => [l.id, l.qty])), takenBy = new Map<string, string>();
  return purchases.map((p) => {
    const suggestions = lines.flatMap((line): Suggestion[] => {
      const reason = reasonOf(p, line);
      return reason ? [{ line, reason, newer: !!p.orderSeen && line.createdAt > p.orderSeen, left: left.get(line.id)! }] : [];
    }).sort((a, b) => REASONS.indexOf(a.reason) - REASONS.indexOf(b.reason) || BEST.indexOf(a.line.status) - BEST.indexOf(b.line.status)
      || +a.newer - +b.newer || a.line.createdAt.localeCompare(b.line.createdAt));
    const same = suggestions.filter((s) => s.reason === 'same-in-cart' || s.reason === 'same-want'), free = same.filter((s) => s.left > 0);
    const said = chosen[p.id], filled = !said && free.length === 1;
    const parts: Part[] = said ?? (filled ? [{ line: free[0]!.line, qty: p.qty }] : []);
    const taken = said || free.length ? undefined : same.map((s) => takenBy.get(s.line.id)).find(Boolean);
    for (const { line, qty } of parts) if (line && line.status !== 'bought') {
      left.set(line.id, Math.max(0, round((left.get(line.id) ?? 0) - qty)));
      takenBy.set(line.id, p.id);
    }
    return { suggestions, parts, filled, ...(taken && { taken }) };
  });
}

/** By open line what waits to be sorted and is the same product and choice: how many, and the first of these purchases. Only a hint: nothing says that they belong together. */
export function waitingOn(lines: Item[], purchases: Purchase[]): Map<string, { qty: number; id: string }> {
  const by = new Map<string, { qty: number; id: string }>(), out: typeof by = new Map();
  for (const p of purchases) if (p.state === 'to-sort' && p.productKey !== null) by.set(p.productKey, { id: p.id, ...by.get(p.productKey), qty: round((by.get(p.productKey)?.qty ?? 0) + p.qty) });
  for (const l of lines) if (isOpen(l) && hasOwnId(l.productId) && by.has(l.productKey)) out.set(l.id, by.get(l.productKey)!);
  return out;
}

/** What confirming does with a line. split: it keeps the rest, line.qty - qty. */
export const effect = (line: Item, qty: number) => (line.status === 'bought' ? 'added' : line.qty > qty ? 'split' : 'became');

// ---- Confirming

export interface Choice { /** The purchase. */ id: string; parts: Part[] }
/** ids: the lines that were changed or made, to sync. done and changed: ids of purchases. changed: the purchase or a line is not what was shown any more, so nothing was written for it. */
export interface Confirmed { done: string[]; changed: string[]; ids: string[] }

/** What a person sees of a line when choosing it. Tags and notes stay as they are, whatever they are. */
const shown = (l: Item) => JSON.stringify([l.name, l.variants, l.qty, l.status, l.price, l.currency, l.project]);

/** Do what the person chose, for one purchase or all ticked ones, in the order shown. One transaction, which reads everything again. */
export const confirmPurchases = (list: ListId, choices: Choice[]): Promise<Confirmed> => on(list, (db) => db.transaction('rw', db.items, db.purchases, async () => {
  const out: Confirmed = { done: [], changed: [], ids: [] }, ids = new Set<string>(), now = new Date().toISOString();
  const lines = new Map<string, Item>();
  for (const { parts } of choices) for (const { line } of parts) { const here = line && (await db.items.get(line.id)); if (here) lines.set(here.id, here); }
  const before = new Map(lines);
  const put = async (it: Item) => { lines.set(it.id, it); ids.add(it.id); await db.items.put(it); };
  /** Lines of a purchase that was left out. What the rows below said about them counted on it. */
  const skipped = new Set<string>();

  for (const { id, parts } of choices) {
    const p = await db.purchases.get(id);
    // Compared with the list before this click: the rows of one click were shown together. But a line that one of them used up is not there for the next.
    const as = (l: Item) => { const was = before.get(l.id); return !!was && shown(was) === shown(l) && lines.get(l.id)!.status === l.status; };
    const used = parts.flatMap(({ line }) => (line ? [line.id] : []));
    if (p?.state !== 'to-sort' || used.some((x) => skipped.has(x)) || !parts.every(({ line }) => !line || as(line))) { used.forEach((x) => skipped.add(x)); out.changed.push(id); continue; }
    if (!parts.every(({ qty }) => qty > 0) || round(parts.reduce((n, { qty }) => n + qty, 0)) !== round(p.qty) || new Set(used).size < used.length) throw new Error(`The quantities must add up to ${p.qty}, each line once.`);
    const done: Done[] = [];
    for (const part of parts) {
      const { qty } = part, line = part.line && lines.get(part.line.id)!, order = { id: p.orderId, qty };
      const own = line ? {} : { project: (part as { project: string | null }).project || null, tags: (part as { tags: string[] }).tags };
      const read: Item = { ...toItem({ ...emptyExtracted(), name: p.name || null, price: p.price, currency: p.currency, image: p.image, variants: p.variants, seller: p.seller, url: p.url, productId: p.productId, qty },
        { site: p.site, capturedFrom: 'listing', adapterVersion: p.adapterVersion, addedBy: p.recordedBy, status: 'bought', now, ...own }), orders: [order] };
      if (!line) { await put(read); done.push({ how: 'new', line: read.id, qty }); continue; }
      const orders = [...(line.orders ?? []), order], how = effect(line, qty);
      // The order is not sent to Notion, so updatedAt stays, as in correctKeys.
      if (how === 'added') { const next = { ...line, orders }; lines.set(line.id, next); await db.items.put(next); done.push({ how, line: line.id, qty }); continue; }
      const seen = priceSeen(line, read), point = seen.priceHistory[line.priceHistory.length];
      const was: Was = { status: line.status, qty: line.qty, price: line.price, priceBy: line.priceBy, currency: line.currency, originalPrice: line.originalPrice, ...(point && { point }) };
      const bought: Item = { ...line, ...seen, status: 'bought', qty, orders, updatedAt: now };
      if (how === 'became') { await put(bought); done.push({ how, line: line.id, qty, was }); continue; }
      await put({ ...bought, id: read.id, orders: [order] });
      await put({ ...line, qty: round(line.qty - qty), updatedAt: now });
      done.push({ how, line: read.id, from: line.id, qty, was });
    }
    await db.purchases.put({ ...p, state: 'sorted', decidedAt: now, done });
    out.done.push(id);
  }
  return { ...out, ids: [...ids] };
}));

// ---- Taking back

/** ids: the lines that were changed, to sync; deleted ones go with any sync. moved: nothing was done, because a line of it is on these lists now.
 *  gone: so many parts whose line was not found, so nothing could be taken back there. kept: so many whose line is not Bought any more, or is by another
 *  purchase: someone had decided about it since, so it only lost the order. */
export interface Undone { ids: string[]; gone: number; kept: number; moved?: ListId[] }

/** Take back what this purchase did, at any time, and leave what was changed since. It is to sort again. undefined: it was not sorted any more.
 *  Not while a line of it is on another list: that one would stay Bought, and the purchase would wait as well. */
export const undoPurchase = (list: ListId, id: string): Promise<Undone | undefined> => on(list, async (db) => {
  const p = await db.purchases.get(id);
  if (p?.state !== 'sorted') return;
  const { moved } = await foundNow(list, p);
  return moved.length ? { ids: [], gone: 0, kept: 0, moved } : undo(db, id);
});
async function foundNow(list: ListId, p: Purchase): Promise<Found> {
  const lists = await readLists([p.orderId]);
  return trace(lists).foundOf(list, lists.flatMap((k) => k.purchases).find((x) => x.id === p.id)!);
}
async function undo(db: OpenCartDB, id: string): Promise<Undone | undefined> {
  const c = await getConfig(db.list), ds = c?.token ? c.dataSourceId : undefined;
  return db.transaction('rw', [db.items, db.purchases, db.deleted, db.rows], async () => {
    const p = await db.purchases.get(id);
    if (p?.state !== 'sorted') return;
    const out: Undone = { ids: [], gone: 0, kept: 0 }, now = new Date().toISOString(), before = new Set(p.before);
    const put = async (it: Item) => { out.ids.push(it.id); await db.items.put({ ...it, updatedAt: now }); };
    for (const d of p.done ?? []) {
      const line = (await db.items.get(d.line)) ?? (await cameBack(db, p, d));
      if (line ? !isProduct(ofLine(line), line.productId, p) : d.how !== 'new') before.add(d.line);
      if (!line) {
        out.gone++;
        // The delete can still be taken back. Then this is sorted again too, or the line and the purchase would count it twice.
        const note = await db.deleted.get([REMOVED, d.line]);
        if (note?.undo) await db.deleted.put({ ...note, undo: { ...note.undo, sorted: { ...note.undo.sorted, [p.id]: { decidedAt: p.decidedAt, done: p.done } } } });
        continue;
      }
      const free = withoutOrder(line, p.orderId, d.qty);
      if (d.how === 'added') { await db.items.put(free); continue; }
      if (line.status !== 'bought' || (await boughtSince(db, line, p, d))) { await db.items.put(free); out.kept++; continue; }
      // More on it than this purchase, and another order: an equal line was moved into it. That part stays bought.
      const more = free.orders ? round(line.qty - d.qty) : 0;
      if (more > 0) await put({ ...free, qty: more });
      const from = d.how === 'split' ? await db.items.get(d.from) : undefined;
      if (from && d.how === 'split' && (isOpen(from) || from.status === d.was.status)) await put({ ...from, qty: round(from.qty + d.qty) });
      else if (d.how !== 'new') {
        const { orders, ...rest } = free;
        await put({ ...(more > 0 ? { ...rest, id: crypto.randomUUID() } : free), ...priceBefore(line, p, d.was), status: d.was.status, qty: d.how === 'split' ? d.qty : d.was.qty });
        await knewBought(db, line.id);
        continue;
      }
      if (more > 0) continue;
      // Our own "bought" goes, but not one that someone else set after the line had another status in Notion.
      await knewBought(db, line.id);
      await deleteItems([line.id], ds, db, '', () => ({ ...free, status: 'want' }));
    }
    const { done, decidedAt, ...rest } = p;
    await db.purchases.put({ ...rest, ...(before.size && { before: [...before] }), state: 'to-sort' });
    return { ...out, ids: [...new Set(out.ids)] };
  });
}
/** A line of it was found on no list, and no other one was moved to another list, where Undo does not reach: sorting it again would count that part twice. */
export const canSortAgain = ({ purchase: p, gone, moved }: Found) => p?.state === 'ignored' || (p?.state === 'sorted' && gone > 0 && !moved.length);
/** From the page of orders: to sort again what was ignored, or whose line is gone. What is left of it is taken back. gone: as the row said it.
 *  undefined: that is not so any more, and nothing was done. */
export const sortAgain = (list: ListId, id: string, gone?: number): Promise<Undone | undefined> => on(list, async (db) => {
  const p = await db.purchases.get(id);
  if (p?.state === 'ignored' && gone) return;
  if (p?.state === 'ignored') return (await changeIn(db, id, 'ignored', putBack)) ? { ids: [], gone: 0, kept: 0 } : undefined;
  if (p?.state !== 'sorted') return;
  const found = await foundNow(list, p);
  if (!canSortAgain(found) || found.gone !== (gone ?? found.gone)) return;
  // With equal lines Undo can mean another one than was said, or none.
  let missing = 0;
  const back = new Set<string>(); // one line stands for one part
  for (const d of p.done!) if (!(await db.items.get(d.line))) { const line = await cameBack(db, p, d); if (!line || back.has(line.id)) missing++; else back.add(line.id); }
  return missing === found.gone ? undo(db, id) : undefined;
});

/** It got another status by hand after this purchase, and then another purchase made it Bought: it is that one's now, with its quantity. The orders stand in the order of the clicks. */
async function boughtSince(db: OpenCartDB, line: Item, p: Purchase, d: Done): Promise<boolean> {
  const at = (id: string, qty: number) => (line.orders ?? []).findIndex((o) => o.id === id && o.qty === qty), mine = at(p.orderId, d.qty);
  return (await db.purchases.filter((x) => x.id !== p.id && !!x.done?.some((y) => y.line === line.id && y.how === 'became' && at(x.orderId, y.qty) > mine)).count()) > 0;
}
/** The Bought line after it was moved to another list and back: it has another id then, and still the order. undefined: it is not here, or two can be meant. */
async function cameBack(db: OpenCartDB, p: Purchase, { line, qty, how }: Done): Promise<Item | undefined> {
  const same = await db.purchases.where('orderId').equals(p.orderId).toArray(), others = new Set(same.flatMap((x) => (x.done ?? []).map((d) => d.line)).filter((id) => id !== line));
  const all = await db.items.filter((l) => !others.has(l.id) && !!l.orders?.some((o) => o.id === p.orderId && o.qty === qty)).toArray();
  const mine = all.filter((l) => sameRow(ofLine(l), p)), fit = mine.length ? mine : how !== 'new' ? all : all.filter((l) => !same.some((x) => x.id !== p.id && isProduct(ofLine(l), l.productId, x)));
  return fit.length === 1 ? fit[0] : undefined;
}
function withoutOrder({ orders = [], ...line }: Item, id: string, qty: number): Item {
  const at = orders.findIndex((o) => o.id === id && o.qty === qty), left = orders.filter((_, i) => i !== at);
  return left.length ? { ...line, orders: left } : line;
}
/** The price from before, unless someone saw or typed another one since. */
function priceBefore(line: Item, p: Purchase, { status, qty, point, ...price }: Was): Partial<Item> {
  if (!point && line.price === price.price) return price;
  const at = line.priceHistory.findIndex((x) => x.at === point?.at && x.price === point.price && x.by === point.by);
  return { ...(line.price === p.price && price), priceHistory: line.priceHistory.filter((_, i) => i !== at) };
}
/** Our own "bought" can be in Notion although its answer never came. "Bought" wins over a change made without knowing of it, but this one is made on purpose. */
const knewBought = (db: OpenCartDB, id: string) => db.rows.filter((r) => r.id === id && r.sent?.keys.Status === 'bought').modify((r) => {
  r.seen.Status = r.mine.Status = 'bought';
  delete r.sent!.keys.Status;
});

// ---- A backup

/** Orders that an import has put on a Bought line, each with that line now and before. */
export type Brought = { now: Item; was?: Item; id: string; qty: number }[];
export function broughtBy(now: Item, was?: Item): Brought {
  const had = [...(was?.orders ?? [])];
  return now.status !== 'bought' ? [] : (now.orders ?? []).flatMap(({ id, qty }) => {
    const at = had.findIndex((o) => o.id === id && o.qty === qty);
    if (at >= 0) had.splice(at, 1);
    return at >= 0 ? [] : [{ now, was, id, qty }];
  });
}
/** A purchase that waits is sorted when an import has brought a Bought line with its order, or it would count twice. What it did is what the import did,
 *  so Undo takes back that. What the line does not cover stands as a part whose line was not found. Takes these orders out of brought; gives the purchases to write. */
export function sortedByImport(purchases: Purchase[], brought: Brought): Purchase[] {
  const now = new Date().toISOString(), out: Purchase[] = [], waiting = purchases.filter((p) => p.state === 'to-sort').sort((a, b) => a.row - b.row);
  for (const p of purchases) for (const d of p.done ?? []) {
    const at = brought.findIndex((b) => b.now.id === d.line && b.id === p.orderId && b.qty === d.qty);
    if (at >= 0) brought.splice(at, 1);
  }
  const isOf = (b: Brought[number], p: Purchase) => b.id === p.orderId && (waiting.some((x) => x.before?.includes(b.now.id)) ? !!p.before?.includes(b.now.id) : isProduct(ofLine(b.now), hasOwnId(b.now.productId) ? b.now.productId : null, p));
  for (const exact of [true, false]) for (const p of waiting) {
    const done: Done[] = [];
    let left = p.qty;
    while (left > 0 && !out.some((x) => x.id === p.id)) {
      const at = brought.findIndex((b) => isOf(b, p) && (!exact || b.qty === p.qty));
      if (at < 0) break;
      const [{ now: line, was, qty }] = brought.splice(at, 1) as [Brought[number]], part = { line: line.id, qty };
      // A line with more on it than this order is not of this purchase alone.
      if (was?.status === 'bought' || line.qty !== qty) done.push({ ...part, how: 'added' });
      else if (was) done.push({ ...part, how: 'became', was: { status: was.status, qty: was.qty, price: was.price, priceBy: was.priceBy, currency: was.currency, originalPrice: was.originalPrice } });
      else done.push({ ...part, how: 'new' });
      left = round(left - qty);
    }
    if (!done.length) continue;
    if (left > 0) done.push({ how: 'new', line: crypto.randomUUID(), qty: left });
    out.push({ ...p, state: 'sorted', decidedAt: now, done });
  }
  return out;
}

// ---- Without a line. Each gives false when the purchase was not in that state any more, and then does nothing.

type Act = (db: OpenCartDB, p: Purchase) => Promise<unknown>;
const changeIn = (db: OpenCartDB, id: string, from: Purchase['state'], act: Act) => db.transaction('rw', db.purchases, async () => {
  const p = await db.purchases.get(id);
  if (p?.state !== from) return false;
  await act(db, p);
  return true;
});
const change = (list: ListId, id: string, from: Purchase['state'], act: Act) => on(list, (db) => changeIn(db, id, from, act));
const putBack: Act = (db, { decidedAt, ...p }) => db.purchases.put({ ...p, state: 'to-sort' });
/** It has nothing to do with this list. It stays recorded, so the popup does not offer it again. */
export const ignorePurchase = (list: ListId, id: string) => change(list, id, 'to-sort', (db, p) => db.purchases.put({ ...p, state: 'ignored', decidedAt: new Date().toISOString() }));
/** Undo of Ignore. */
export const putBackPurchase = (list: ListId, id: string) => change(list, id, 'ignored', putBack);
/** Forget it, so that the popup offers it again: for one that was recorded on the wrong list. */
export const removePurchase = (list: ListId, id: string) => change(list, id, 'to-sort', (db) => db.purchases.delete(id));
