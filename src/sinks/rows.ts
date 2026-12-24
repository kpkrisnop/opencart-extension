import { choiceKey, choiceName } from '../lib/choices';
import { idPerVariantSites } from '../lib/adapters';
import { idIsKey, joinTags, productKey } from '../lib/merge';
import { ItemSchema, STATUSES, type Item } from '../lib/schema';
import { parseVariants, variantText } from '../lib/variants';

// What a list line looks like as a Notion row, and how the two are brought together. No requests and no database here.

type Type = 'title' | 'rich_text' | 'number' | 'select' | 'multi_select' | 'url' | 'files' | 'date';
/** Empty is '' (or null for a number, [] for tags). */
type Value = string | number | null | string[];
/** A cell that holds something OpenCart cannot use, such as an uploaded picture. No take() accepts it. */
const ODD = '\0odd';
const PRICE_BY = 'Price By';

interface Field {
  column: string;
  type: Type;
  options?: object;
  /** What the cell should hold. */
  out(it: Item): Value;
  /** The change to the item, or null for a value that cannot be used: rows are edited by hand and are not trusted. */
  take(v: any, it: Item, at: string): Partial<Item> | null;
}

/** The first n characters, without cutting an emoji in half. */
const clip = (s: string, n: number) => (s.length > n && /[\uD800-\uDBFF]/.test(s[n - 1]!) ? s.slice(0, n - 1) : s.slice(0, n));
/** Notion refuses requests above 500 KB; one Thai letter is 3 bytes. */
const TEXT_MAX = 50_000;
const isWeb = (u: string) => ItemSchema.shape.url.safeParse(u).success;
/** Notion refuses the whole row for one link it cannot read. */
const link = (u: string | undefined) => (u && isWeb(u) && URL.canParse(u) && u.length <= 2000 ? u : '');
const oneLine = (s: string) => s.replace(/\s*[\r\n]+\s*/g, ' ');
const lines = (s: string) => [...new Set(s.split(/[\r\n]+/).map((x) => x.trim()).filter(Boolean))];
const isPrice = (v: unknown) => v === null || (typeof v === 'number' && v >= 0 && v < Infinity);

/** Notion shows Shopee's pictures only when the address ends in a file extension. */
export const jpg = (u: string) => (/^https?:\/\/[\w.-]+\.img\.susercontent\.com\/file\/[^/?#.]+$/i.test(u) ? u + '.jpg' : u);

const text = (column: string, key: 'seller' | 'sku' | 'description' | 'notes' | 'addedBy', none: '' | null | undefined, max = TEXT_MAX): Field =>
  ({ column, type: 'rich_text', out: (it) => clip(it[key] ?? '', max), take: (v) => ({ [key]: v || none }) });
const date = (column: string, key: 'capturedAt' | 'createdAt'): Field =>
  ({ column, type: 'date', out: (it) => it[key], take: (v) => (v ? { [key]: v } : null) });

/** "Som · 1290": the price is part of the text. Whoever changes only the price, by hand or with an OpenCart that does not know the column,
 *  leaves a name that shows by itself that it is about another price. Every computer sees that alike, so none has to correct it. */
const sawText = (name: string | undefined, price: number | null) => { const n = clip(oneLine(name ?? ''), 200).trim(); return n && price !== null ? `${n} · ${price}` : ''; };
/** Also as people type it: "1,290", "฿1290", "1290 THB". Any other text stays part of the name. */
const SAW = /^(.*\S)\s*·\s*(?:\p{Sc}\s*)?(-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:e[+-]?\d+)?)\s*(?:\p{Sc}|[a-z]{3}|baht|บาท)?$/isu;
/** price: undefined for a name typed by hand without one. */
function saw(v: string): { name: string; price?: number } {
  const m = SAW.exec(v.trim());
  return m ? { name: m[1]!, price: Number(m[2]!.replace(/,/g, '')) } : { name: v.trim() };
}

/** Also as people name the option: "Bought", "In cart". */
const asStatus = (v: string) => STATUSES.find((s) => s === v.toLowerCase().replace(/\s+/g, '-'));

export const FIELDS: Field[] = [
  { column: 'Name', type: 'title', out: (it) => clip(it.name, TEXT_MAX), take: (v) => (v.trim() ? { name: v } : null) },
  { column: 'URL', type: 'url', out: (it) => link(it.url), take: (v) => (isWeb(v) ? { url: v } : null) },
  { column: 'Currency', type: 'select', out: (it) => choiceName(it.currency ?? ''), take: (v) => ({ currency: v || null }) },
  { column: 'Price', type: 'number', out: (it) => it.price, take: (v, it, at) => (!isPrice(v) ? null
    : { price: v, priceBy: undefined, priceHistory: v === null || it.priceHistory.at(-1)?.price === v ? it.priceHistory : [...it.priceHistory, { price: v, currency: it.currency, at }] }) },
  { column: PRICE_BY, type: 'rich_text', out: (it) => sawText(it.priceBy, it.price),
    // After Price, whose point in the history then gets the name. The same price seen by someone else is a point of its own.
    take: (v, it, at) => {
      const { name, price = it.price } = saw(v), last = it.priceHistory.at(-1);
      if (!name || it.price === null || price !== it.price) return { priceBy: undefined };
      if (last?.price === price && last.by === name) return { priceBy: name };
      const point = { price, currency: it.currency, at, by: name };
      return { priceBy: name, priceHistory: [...(last?.price === price && last.at === at && !last.by ? it.priceHistory.slice(0, -1) : it.priceHistory), point] };
    } },
  { column: 'Original Price', type: 'number', out: (it) => it.originalPrice, take: (v) => (isPrice(v) ? { originalPrice: v } : null) },
  { column: 'Variant', type: 'rich_text', out: (it) => clip(variantText(it.variants), TEXT_MAX), take: (v) => ({ variants: parseVariants(v) }) },
  { column: 'Qty', type: 'number', out: (it) => it.qty, take: (v) => (v > 0 && v < Infinity ? { qty: v } : null) },
  { column: 'Site', type: 'select', out: (it) => choiceName(it.site), take: (v) => (v ? { site: v } : null) },
  { column: 'Tags', type: 'multi_select', take: (v) => ({ tags: v }),
    // Merged without regard to case, as Notion does. At most 100 on one row.
    out: (it) => joinTags(...it.tags.map(choiceName).filter(Boolean)).slice(0, 100) },
  { column: 'Project', type: 'select', out: (it) => choiceName(it.project ?? ''), take: (v) => ({ project: v || null }) },
  { column: 'Status', type: 'select', options: { options: STATUSES.map((name) => ({ name })) }, out: (it) => it.status,
    take: (v) => { const status = asStatus(v); return status ? { status } : null; } },
  { column: 'Image', type: 'files', out: (it) => jpg(link(it.images[0])), take: (v, it) => (!v ? { images: [] } : isWeb(v) ? { images: [v, ...it.images.slice(1).filter((u) => u !== v)] } : null) },
  date('Captured At', 'capturedAt'),
  text('Notes', 'notes', ''),
  text('Store', 'seller', null),
  text('SKU', 'sku', null),
  { column: 'Product ID', type: 'rich_text', out: (it) => (it.productId === 'unknown' ? '' : clip(it.productId, 2000)), take: (v) => (v.trim() ? { productId: v.trim() } : null) },
  { column: 'Specs', type: 'rich_text', out: (it) => clip(Object.entries(it.specs).map(([k, v]) => `${oneLine(k)}: ${oneLine(v)}`).join('\n'), TEXT_MAX),
    take: (v) => ({ specs: Object.fromEntries(lines(v).map((l) => { const i = l.indexOf(': '); return i < 0 ? [l, ''] : [l.slice(0, i), l.slice(i + 2)]; })) }) },
  text('Added By', 'addedBy', undefined),
  text('Description', 'description', null, 10_000),
  { column: 'Captured From', type: 'select', out: (it) => it.capturedFrom, take: (v) => { const r = ItemSchema.shape.capturedFrom.safeParse(v); return r.success ? { capturedFrom: r.data } : null; } },
  date('Created At', 'createdAt'),
];

export const ITEM_ID = 'Item ID';
export const typeOf = (def: Record<string, unknown>) => Object.keys(def)[0]!;
/** Columns besides the title. */
export const PROPERTIES: Record<string, Record<string, unknown>> = {
  [ITEM_ID]: { rich_text: {} },
  ...Object.fromEntries(FIELDS.slice(1).map((f) => [f.column, { [f.type]: f.options ?? (f.type === 'number' ? { format: 'number' } : {}) }])),
};

// ---- Cells

/** Notion caps one text object at 2000 characters; longer text is split, not cut. */
function richText(s: string) {
  const out = [];
  for (let rest = s; rest; rest = rest.slice(out.at(-1)!.text.content.length)) out.push({ type: 'text', text: { content: clip(rest, 2000) } });
  return out;
}

function toCell(type: Type, v: any) {
  switch (type) {
    case 'title': case 'rich_text': return { [type]: richText(v) };
    case 'number': return { number: v };
    case 'url': return { url: v || null };
    case 'select': return { select: v ? { name: v } : null };
    case 'multi_select': return { multi_select: v.map((name: string) => ({ name })) };
    case 'files': return { files: v ? [{ type: 'external', name: 'image', external: { url: v } }] : [] };
    case 'date': return { date: v ? { start: v } : null };
  }
}

const plain = (parts: any) => (Array.isArray(parts) ? parts.map((x) => x?.plain_text ?? x?.text?.content ?? '').join('') : '');

/** undefined: the row has no such column, or one of another type. */
function fromCell(type: Type, cell: any): Value | undefined {
  if (!cell || (cell.type ?? typeOf(cell)) !== type) return undefined;
  const v = cell[type];
  switch (type) {
    case 'title': case 'rich_text': return plain(v);
    case 'number': return typeof v === 'number' ? v : v === null ? null : ODD;
    case 'url': return typeof v === 'string' ? v : '';
    case 'select': return String(v?.name ?? '');
    case 'multi_select': return Array.isArray(v) ? v.map((o) => choiceName(String(o?.name ?? ''))).filter(Boolean) : [];
    case 'files': return !v?.length ? '' : typeof v[0]?.external?.url === 'string' ? v[0].external.url : ODD;
    case 'date': return !v?.start ? '' : Number.isNaN(Date.parse(v.start)) ? ODD : new Date(v.start).toISOString();
  }
}

/** Two values with the same key count as the same. */
function keyOf(f: Field, v: Value): string {
  if (f.type === 'select') return choiceKey(v as string);
  if (Array.isArray(v)) return v.map(choiceKey).sort().join('\n');
  return JSON.stringify(f.type === 'files' ? jpg(v as string) : v);
}
const localKey = (f: Field, it: Item) => keyOf(f, f.out(it));
const PRICE = FIELDS.find((f) => f.column === 'Price')!, BY = FIELDS.find((f) => f.column === PRICE_BY)!;

/** The cells to send for these columns, and their keys. */
export function toCells(it: Item, columns: Iterable<string>, title = 'Name') {
  const want = new Set(columns);
  const fs = FIELDS.filter((f) => want.has(f.column));
  return {
    properties: Object.fromEntries(fs.map((f) => [f.type === 'title' ? title : f.column, toCell(f.type, f.out(it))])),
    keys: Object.fromEntries(fs.map((f) => [f.column, localKey(f, it)])),
  };
}
export const toProperties = (it: Item, title = 'Name'): Record<string, any> =>
  ({ [ITEM_ID]: { rich_text: richText(it.id) }, ...toCells(it, FIELDS.map((f) => f.column), title).properties });

export interface Page { id: string; /** The data source it is in now. */ ds?: string; itemId: string; created: string; edited: string; trashed: boolean; cells: Record<string, Value | undefined> }

const time = (s: unknown) => new Date(Number.isNaN(Date.parse(String(s))) ? 0 : String(s)).toISOString();
export function readPage(p: any, title = 'Name'): Page {
  return {
    id: p.id, ds: p.parent?.data_source_id, itemId: plain(p.properties?.[ITEM_ID]?.rich_text), created: time(p.created_time), edited: time(p.last_edited_time), trashed: p.in_trash === true,
    cells: Object.fromEntries(FIELDS.map((f) => [f.column, fromCell(f.type, p.properties?.[f.type === 'title' ? title : f.column])])),
  };
}

// ---- Bringing both sides together

/** What this computer knows about one row: a stored copy, so that an edit on either side can be told from an old value. Keys, not values. */
export interface Row {
  ds: string;
  id: string;
  pageId: string;
  created: string;
  edited: string;
  /** Per column, what Notion held when it was last read. */
  seen: Record<string, string>;
  /** Per column, what the item held when both sides last agreed. Another value now is a local edit. null: has to be sent. */
  mine: Record<string, string | null>;
  /** Written to the row, but Notion has not confirmed it: per column the key, and when it was sent. */
  sent?: Sent;
  /** Columns where Notion got a newer value that was not taken, because of an edit made here. When that is taken back, theirs counts. */
  missed?: string[];
  /** The line was deleted here, and OpenCart put the page in the trash at this time. So Undo may take it out. Never for a page that someone else put there:
   *  an item that comes back in another way, such as an import, would go again with it. */
  trashed?: number;
}
export interface Sent { at: string; keys: Record<string, string>; /** Notion was busy: the status was certainly not saved. */ refused?: true }
/** After this, a change whose answer never came is not expected to appear in Notion any more. */
export const LATE_MS = 5 * 60_000;

/** Columns that hold a local edit Notion does not have yet. */
export const edited = (it: Item, row: Row) => FIELDS.filter((f) => row.mine[f.column] !== undefined && row.mine[f.column] !== localKey(f, it)).map((f) => f.column);
/** Columns whose edit was taken back before it was sent, while Notion got a newer value: that one has to be read again. */
export const behind = (it: Item, row: Row) => FIELDS.filter((f) => row.missed?.includes(f.column) && row.mine[f.column] === localKey(f, it)).map((f) => f.column);
/** The same in everything that Notion holds. A comma it took out of a tag is no change. */
export const alike = (a: Item, b: Item) => FIELDS.every((f) => localKey(f, a) === localKey(f, b));
/** Whether Notion holds something else than when it was last read. A column not read before says nothing: after an update that would ask for every row. */
export const differs = (row: Row, page: Page) => FIELDS.some((f) => { const v = page.cells[f.column], was = row.seen[f.column]; return v !== undefined && was !== undefined && keyOf(f, v) !== was; });
/** Two rows with one Item ID: every computer uses the oldest. */
export const older = (a: { created: string; id: string }, b: { created: string; id: string }) => (a.created === b.created ? a.id < b.id : a.created < b.created);

/** Quantity 0 shows as "×0": an empty or odd quantity is never guessed. */
const blank = (p: Page): Item => ({
  id: p.itemId, productKey: p.itemId, site: '', productId: 'unknown', url: '', name: '(no name)', images: [], price: null, currency: null, originalPrice: null,
  variants: [], sku: null, qty: 0, seller: null, description: null, specs: {}, capturedFrom: 'item', capturedAt: p.created, createdAt: p.created, updatedAt: p.edited,
  priceHistory: [], tags: [], project: null, status: 'want', notes: '', aliases: [], adapterVersion: 'Notion',
});

/** The product key follows from the other fields, as in import.ts: a wrong one would merge later saves into another product. */
function rekey(it: Item): Item {
  // A line saved by V1 has its product in its id. Its row has no Product ID until the computer that saved it fills it in.
  const v1 = it.site && it.id.startsWith(it.site + ':');
  const productId = v1 && it.productId === 'unknown' ? it.id.slice(it.site.length + 1).replace(/:[^:]*$/, (hash) => (it.variants.length || idPerVariantSites.has(it.site) ? '' : hash)) || 'unknown' : it.productId;
  const own = productId === 'unknown' || (v1 && !idIsKey(it.site, productId) && it.id.startsWith(`${it.site}:${productId}`));
  return { ...it, productId, productKey: own ? it.id : productKey(it.site, productId, it.variants) };
}

/**
 * Take what others changed in Notion into the item, column by column. A local edit stays, and edited() then lists it.
 * A column seen for the first time has no stored copy: an empty cell gets the local value, else Notion wins,
 * or this side when the waiting local edit is newer. An empty value never replaces another one then.
 */
export function merge(item: Item | undefined, row: Row | undefined, page: Page, ds: string, waiting?: 'newer' | 'older'): { item: Item; row: Row } {
  let it = item ?? blank(page);
  const r: Row = { ds, id: page.itemId, pageId: page.id, created: page.created, edited: page.edited, seen: { ...row?.seen }, mine: { ...row?.mine }, ...(row?.sent && { sent: { ...row.sent, keys: { ...row.sent.keys } } }) };
  const done = (s: unknown) => s === 'bought' || s === 'dropped';
  /** Of two that were set without knowing of each other, the higher one stays. */
  const rank = (s: unknown) => (s === 'bought' ? 2 : done(s) ? 1 : 0);
  const empty = (v: Value) => v === null || v === '' || (Array.isArray(v) && !v.length);
  /** The price was taken from Notion: who saw it can then only come from there too. */
  let moved = false;
  const missed = new Set(row?.missed);
  // Stored before 1.4.0, which did not note what was missed.
  const early = !!row && r.seen[PRICE_BY] === undefined && r.mine[PRICE_BY] === undefined;
  for (const f of FIELDS) {
    const c = f.column, raw = page.cells[c];
    if (raw === undefined) continue;
    const v = (c === 'Status' && asStatus(raw as string)) || raw, now = keyOf(f, raw), local = localKey(f, it), sent = r.sent?.keys[c];
    let was = r.seen[c];
    // "Bought" as before, but the row was edited since: our change can have been saved, and someone bought it after that.
    const again = c === 'Status' && v === 'bought' && local !== now && !!row && page.edited > row.edited && !row.sent?.refused;
    if (item && sent !== undefined && (now !== was || again)) {
      delete r.sent!.keys[c];
      if (c === 'Status' && rank(v) !== rank(it.status)) {
        // "Bought" or "dropped" on either side stays, whoever was later and whoever set it: losing it means buying twice.
        r.mine[c] = rank(v) > rank(it.status) ? local : null;
        was ??= '\0none';
      } else if (now === sent) {
        // It was saved after all. When the edit was taken back here meanwhile, only a recent value is ours and not someone else's.
        if (local !== r.mine[c] || Date.parse(page.edited) <= Date.parse(r.sent!.at) + LATE_MS) { r.mine[c] = sent; was = now; missed.delete(c); }
      } else {
        // Someone changed it after we read the row to send this, so theirs is the later one. Only what was typed here since stays.
        r.mine[c] = local === r.mine[c] ? local : sent;
        was ??= '\0none';
      }
    }
    const adopt = () => {
      const change = v === ODD ? null : f.take(v, it, page.edited);
      if (change) it = { ...it, ...change };
      r.mine[c] = localKey(f, it);
    };
    // Without the price nothing tells whose name this is.
    if (c === PRICE_BY && page.cells.Price === undefined) continue;
    r.seen[c] = now;
    // Not if the cell is empty: 1.3.0 could also store that after Notion lost the values of a column, and nobody cleared them.
    const newer = missed.delete(c), news = now !== was || newer || (early && !empty(v) && r.mine[c] !== now);
    // A name typed by hand gets its price below. One that was there before the price changed is about the old price.
    const by = c === PRICE_BY ? saw(v as string) : undefined, typed = !!by?.name && by.price === undefined;
    if (by && item) {
      const here = keyOf(PRICE, it.price), same = here === keyOf(PRICE, page.cells.Price!);
      if (by.price !== undefined ? by.price !== it.price : typed ? !same || (moved && now === was && item.price !== null) : !same) {
        // Says nothing about our price. When that is on its way, what we know about it goes along, also nothing. When it is there already, our name
        // or, without one, the removal of a typed name. Else nothing: "Som · 100" beside another price already says that the name is unknown.
        r.mine[c] = local !== now && (same ? typed || local !== keyOf(f, '') : r.mine.Price !== here) ? null : local;
        continue;
      }
    }
    if (!item || (by && moved)) adopt();
    else if (local === now) r.mine[c] = local;
    // "Bought" wins over any edit made without knowing of it. "mine" says "bought" only when it was known here: a change after that is on purpose.
    else if (c === 'Status' && v === 'bought' && (news || r.mine[c] !== now)) adopt();
    // A cart page sets "in cart" by itself. On an old copy that must not undo a "dropped" made elsewhere either.
    else if (news && c === 'Status' && it.status === 'in-cart' && done(v)) adopt();
    // First contact with a waiting line: "bought" on either side stays, whatever is newer. Losing it means buying twice.
    else if (was === undefined && waiting && c === 'Status' && rank(v) !== rank(it.status)) { if (rank(v) > rank(it.status)) adopt(); else r.mine[c] = null; }
    // Seen before, then not usable for a while (see checkColumns): an edit made here meanwhile stays.
    else if (was === undefined && r.mine[c] !== undefined && r.mine[c] !== local) { if (r.mine[c] !== null && !empty(v)) missed.add(c); continue; }
    else if (was === undefined) { if (empty(v) || (waiting === 'newer' && r.mine[c] === undefined && !empty(f.out(it)))) r.mine[c] = null; else adopt(); }
    else if (news && r.mine[c] === local) adopt();
    else if (news && r.mine[c] !== null) missed.add(c);
    if (c === 'Price' && item && it.price !== item.price) {
      moved = true;
      // The name went with the old price. That is not an edit made here.
      if (r.mine[PRICE_BY] !== undefined) r.mine[PRICE_BY] = localKey(BY, it);
      delete r.sent?.keys[PRICE_BY];
    }
    if (typed && it.priceBy) r.mine[c] = null;
    // Uploaded by 1.1.0 without the extension.
    if (f.type === 'files' && v !== ODD && jpg(v as string) !== v) r.mine[c] = null;
  }
  if (r.sent && !Object.keys(r.sent.keys).length) delete r.sent;
  if (missed.size) r.missed = [...missed];
  if (it === item) return { item, row: r };
  if (item && page.edited > it.updatedAt) it = { ...it, updatedAt: page.edited };
  if (it.site !== item?.site || it.productId !== item.productId || it.variants !== item.variants) it = rekey(it);
  return { item: it, row: r };
}

/** After sending: both sides agree on these columns. */
export function agree(row: Row, page: Page, keys: Record<string, string>): Row {
  const seen = Object.fromEntries(FIELDS.filter((f) => f.column in keys && page.cells[f.column] !== undefined).map((f) => [f.column, keyOf(f, page.cells[f.column]!)]));
  const { sent, missed, ...rest } = row, left = missed?.filter((c) => !(c in keys)), open = Object.entries(sent?.keys ?? {}).filter(([c]) => !(c in keys));
  return { ...rest, seen: { ...row.seen, ...seen }, mine: { ...row.mine, ...keys }, ...(left?.length && { missed: left }), ...(sent && open.length && { sent: { ...sent, keys: Object.fromEntries(open) } }) };
}
