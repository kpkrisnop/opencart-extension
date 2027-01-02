import type { Adapter, FieldName, Page, Source } from './adapter-schema';
import { applyTransform, parsePrice } from './transforms';
import { emptyExtracted, type Extracted } from './extracted';
import { nameFits, rowLink, type PageDataRow } from './page-data';
import type { Variant } from './schema';
import { parseVariants } from './variants';

export interface Ctx {
  doc: Document;
  url: string;
  /** The row element in cart mode, else the document. */
  root: Document | Element;
  /** The shop's domain. */
  site?: string;
  /** The row's quantity, for sources with "perQty". */
  qty?: number | null;
  /** The row's page data, for "page-data" sources. */
  data?: PageDataRow['values'];
}

const NUMERIC: FieldName[] = ['price', 'originalPrice', 'qty'];
const cache = new WeakMap<Document, unknown[]>();

/** Every JSON-LD node in the document, @graph and arrays flattened. Invalid blocks are skipped. */
export function jsonLdNodes(doc: Document): any[] {
  let nodes = cache.get(doc) as any[] | undefined;
  if (nodes) return nodes;
  nodes = [];
  const walk = (o: any) => {
    if (Array.isArray(o)) o.forEach(walk);
    else if (o && typeof o === 'object') {
      nodes!.push(o);
      if (o['@graph']) walk(o['@graph']);
    }
  };
  for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try { walk(JSON.parse(s.textContent || '')); } catch { /* invalid block: skip */ }
  }
  cache.set(doc, nodes);
  return nodes;
}

export function findJsonLd(doc: Document, type = 'Product'): any | undefined {
  return jsonLdNodes(doc).find((n) => [].concat(n['@type'] ?? []).some((t: string) => String(t).toLowerCase() === type.toLowerCase()));
}

/** "a.b[0].c": arrays met without an explicit index yield their first element. */
export function getPath(obj: any, path: string): any {
  let cur = obj;
  for (const part of path.split('.').filter(Boolean)) {
    const m = part.match(/^([^[\]]*)((?:\[\d+\])*)$/);
    if (!m) return undefined;
    if (m[1]) {
      if (Array.isArray(cur)) cur = cur[0];
      cur = cur?.[m[1]];
    }
    for (const idx of m[2]?.match(/\d+/g) ?? []) cur = cur?.[Number(idx)];
    if (cur === undefined || cur === null) return undefined;
  }
  return cur;
}

const isEl = (r: Document | Element): r is Element => r.nodeType === 1;
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

/** What the user sees in a form control. The value attribute is only the initial value; frameworks often leave it stale. */
export function liveValue(el: Element): string | null {
  const field = /^(input|select|textarea)$/i.test(el.tagName) && !/^(checkbox|radio)$/i.test(el.getAttribute('type') ?? '');
  // An emptied box is empty: falling back to the attribute would bring back its initial 1.
  return field ? (el as HTMLInputElement).value : el.getAttribute('value');
}

/** What an option says: the attribute if asked for and present, else its text, else the words a swatch without text carries. */
function said(el: Element | null, attr?: string): string {
  if (!el) return '';
  const img = el.matches('img') ? el : el.querySelector('img[alt]');
  const s = (attr && el.getAttribute(attr)) || text(el) || el.getAttribute('aria-label') || el.getAttribute('title') || img?.getAttribute('alt') || '';
  return s.replace(/\s+/g, ' ').trim();
}

function resolveUrl(v: string, base: string) {
  try { return new URL(v, base).href; } catch { return v; }
}

function scalar(v: any): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v === 'object') v = v.url ?? v.name ?? v['@id'] ?? v.value;
  if (v === undefined || v === null || typeof v === 'object') return null;
  return String(v);
}

/** The elements a css source points at. No sel = the row itself. */
function cssMatches(src: Source, { doc, root }: Ctx): Element[] {
  const base: Document | Element | null = src.closest ? (isEl(root) ? root.closest(src.closest) : doc.querySelector(src.closest)) : root;
  if (!base) return [];
  if (!src.sel) return [isEl(base) ? base : doc.documentElement];
  return src.all ? [...base.querySelectorAll(src.sel)] : [base.querySelector(src.sel)].filter((e): e is Element => !!e);
}

/** Raw value for one source: a string, a list of strings (all / arrays), or null. */
export function readSource(src: Source, ctx: Ctx): string | string[] | null {
  const { doc, root } = ctx;
  switch (src.from) {
    case 'const':
      return src.value === undefined ? null : String(src.value);
    case 'page-data': {
      const vals = src.keys!.map((k) => ctx.data?.[k] ?? '');
      return vals.includes('') ? null : vals.join(src.join ?? '.');
    }
    case 'url': {
      if (!src.pattern) return ctx.url;
      const m = ctx.url.match(new RegExp(src.pattern, src.flags));
      return m ? (m[src.group ?? (m.length > 1 ? 1 : 0)] ?? null) : null;
    }
    case 'meta': {
      const n = src.name!.replace(/["\\]/g, '\\$&');
      const el = doc.querySelector(`meta[property="${n}"], meta[name="${n}"], meta[itemprop="${n}"]`);
      return el?.getAttribute('content')?.trim() || null;
    }
    case 'jsonld': {
      const node = findJsonLd(doc, src.type);
      const v = node === undefined ? undefined : src.all ? getPathAll(node, src.path!) : getPath(node, src.path!);
      if (Array.isArray(v)) return v.map(scalar).filter((x): x is string => !!x);
      return scalar(v);
    }
    case 'script-json': {
      let raw: string | null = null;
      if (src.sel) raw = doc.querySelector(src.sel)?.textContent ?? null;
      if (src.pattern) {
        const re = new RegExp(src.pattern, src.flags);
        const hay = raw !== null ? [raw] : [...doc.querySelectorAll('script')].map((s) => s.textContent ?? '');
        raw = null;
        for (const h of hay) {
          const m = h.match(re);
          if (m) { raw = m[src.group ?? 1] ?? m[0] ?? null; break; }
        }
      }
      if (!raw) return null;
      try {
        const v = getPath(JSON.parse(raw), src.path!);
        if (Array.isArray(v)) return v.map(scalar).filter((x): x is string => !!x);
        return scalar(v);
      } catch { return null; }
    }
    case 'text-regex': {
      const el = src.sel ? root.querySelector(src.sel) : isEl(root) ? root : doc.body;
      const t = el?.textContent?.replace(/\s+/g, ' ') ?? '';
      const m = t.match(new RegExp(src.pattern!, src.flags));
      return m ? (m[src.group ?? (m.length > 1 ? 1 : 0)]?.trim() ?? null) : null;
    }
    case 'css': {
      const vals = cssMatches(src, ctx)
        .map((el) => {
          if (!src.attr || src.attr === 'text') return text(el);
          const v = (src.attr === 'value' ? liveValue(el) : el.getAttribute(src.attr))?.trim() ?? '';
          return v && (src.attr === 'href' || src.attr === 'src') ? resolveUrl(v, ctx.url) : v;
        })
        .filter(Boolean);
      if (!vals.length) return null;
      return src.all ? vals : vals[0]!;
    }
  }
}

function getPathAll(node: any, path: string): any {
  // Like getPath but keeps a trailing array (e.g. "image" -> all images).
  const parts = path.split('.');
  const last = parts.pop()!;
  const parent = parts.length ? getPath(node, parts.join('.')) : node;
  const p = Array.isArray(parent) ? parent[0] : parent;
  return p?.[last];
}

function finish(src: Source, v: string, ctx: Ctx): string {
  for (const t of src.transform ?? []) v = applyTransform(v, t, ctx.url);
  return v.trim();
}

/** The number in v; with "perQty" a line total becomes the price of one piece. */
function amount(src: Source, v: string, ctx: Ctx): number | null {
  const n = parsePrice(v);
  if (n === null || !src.perQty) return n;
  return ctx.qty && ctx.qty > 0 ? Math.round((n / ctx.qty) * 100) / 100 : null;
}

/** Name/value entries of one source. Without "pair", each text is read as "Name: value" when it has that form. Transforms apply to the value. */
function readPairs(src: Source, ctx: Ctx): Variant[] {
  if (!src.pair) return [readSource(src, ctx) ?? []].flat().flatMap((v) => parseVariants(finish(src, v, ctx)));
  const { label, labelAttr, value, valueAttr } = src.pair;
  return cssMatches(src, ctx).flatMap((el) => {
    const v = finish(src, said(value ? el.querySelector(value) : el, valueAttr), ctx);
    const name = label ? said(el.querySelector(label), labelAttr).replace(/\s*[:：]$/, '') : '';
    return v ? [{ name: name || null, value: v }] : [];
  });
}

/** A time as the page has it: seconds or milliseconds since 1970, or text. As ISO text, because times are compared as text. */
function isoTime(v: string): string | null {
  const t = new Date(/^\d{9,10}$/.test(v) ? Number(v) * 1000 : /^\d{12,13}$/.test(v) ? Number(v) : v);
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
}

const hostOf = (url: string, base?: string) => { try { return new URL(url, base).hostname; } catch { return ''; } };

/** The page is on the shop's domain or a subdomain of it. */
export const onSite = (site: string, url: string) => { const h = hostOf(url); return h === site || h.endsWith('.' + site); };

const ADDRESS: FieldName[] = ['image', 'images', 'url'];
/** Pictures load by themselves, so an address built by the adapter could carry page data to any computer. An address therefore stays on
 *  the shop's own domain or on a host that stood in a value itself. Always the whole address, or null: "https:host" means a path of the shop
 *  here, but another host in the popup. */
function address(src: Source, v: string, raw: string | string[], ctx: Ctx): string | null {
  const full = resolveUrl(v, ctx.url), host = hostOf(full);
  if (!/^https?:\/\//.test(full) || !host) return null;
  // The values as the page has them: what "join" puts between them is the adapter's.
  const values = src.from === 'page-data' ? src.keys!.map((k) => String(ctx.data?.[k] ?? '')) : [raw].flat();
  return onSite(ctx.site ?? hostOf(ctx.url), full) || values.some((r) => [...r.matchAll(/\/\/([^/?#\s:"']+)/g)].some((m) => m[1]!.toLowerCase() === host)) ? full : null;
}

/** First source that yields a non-empty value wins. "variants" gives a list, "specs" an object. */
export function readField(field: FieldName, sources: Source[], ctx: Ctx): string | string[] | number | Variant[] | Record<string, string> | null {
  for (const src of sources) {
    if (field === 'variants' || field === 'specs') {
      const pairs = readPairs(src, ctx);
      if (field === 'variants') { if (pairs.length) return pairs; continue; }
      const specs = new Map<string, string>();
      // A name used twice keeps both values.
      for (const { name, value } of pairs) if (name && specs.get(name) !== value) specs.set(name, specs.has(name) ? `${specs.get(name)}, ${value}` : value);
      if (specs.size) return Object.fromEntries(specs);
      continue;
    }
    const raw = readSource(src, ctx);
    if (raw === null) continue;
    if (Array.isArray(raw)) {
      const vals = raw.map((v) => finish(src, v, ctx)).filter(Boolean);
      if (field === 'images') {
        const whole = vals.flatMap((v) => address(src, v, raw, ctx) ?? []);
        if (whole.length) return whole;
        continue;
      }
      if (!vals.length) continue;
      const joined = vals.join(src.join ?? ' / ');
      if (ADDRESS.includes(field)) {
        const whole = address(src, joined, raw, ctx); // only now: "join" can make another host
        if (whole) return whole;
        continue;
      }
      if (!NUMERIC.includes(field)) return joined;
      const n = amount(src, joined, ctx);
      if (n !== null) return n;
      continue;
    }
    let v: string | null = finish(src, raw, ctx);
    if (v && ADDRESS.includes(field)) v = address(src, v, raw, ctx);
    if (!v) continue;
    if (NUMERIC.includes(field)) {
      const n = amount(src, v, ctx);
      if (n !== null) return n;
      continue;
    }
    if (field === 'orderSeen') {
      const at = isoTime(v);
      if (at) return at;
      continue;
    }
    return field === 'images' ? [v] : v;
  }
  return null;
}

export function runFields(fields: Page['fields'], ctx: Ctx): Partial<Extracted> {
  const out: Partial<Extracted> = {};
  if (fields.qty) ctx = { ...ctx, qty: readField('qty', fields.qty, ctx) as number | null };
  for (const [field, sources] of Object.entries(fields) as [FieldName, Source[]][]) {
    const v = readField(field, sources, ctx);
    if (v !== null) (out as any)[field] = v;
  }
  if (out.images?.length && !out.image) out.image = out.images[0];
  // The list shows the first picture: that of the chosen colour, when the adapter reads one.
  if (out.image) out.images = [out.image, ...(out.images ?? []).filter((u) => u !== out.image)];
  return out;
}

/** Shop software whose shops have domains of their own, and an element that only its pages have. It stands here and not in the adapter:
 *  adapters are downloaded, and one must not be able to choose the domains it reads. */
const PLATFORMS: Record<string, string> = { 'lnwshop.com': '.widgetPage .pageUnderwear' };
const madeWith = (a: Adapter, doc?: Document) => !!a.platform && Object.hasOwn(PLATFORMS, a.site) && !!doc?.querySelector(PLATFORMS[a.site]!);

/** doc: needed to recognise shops of a platform on their own domain. An adapter for the domain itself goes first. */
export function findPage(adapters: Adapter[], url: string, doc?: Document): { adapter: Adapter; page: Page } | null {
  // Before any regular expression of the adapter: it must not touch other shops.
  const own = adapters.filter((a) => onSite(a.site, url));
  for (const adapter of own.length ? own : adapters.filter((a) => madeWith(a, doc)))
    for (const page of adapter.pages)
      if (new RegExp(page.match).test(url)) return { adapter, page };
  return null;
}

/** Selectors the browser does not accept. The schema cannot tell: that takes a document. */
export function badSelectors(pages: Page[], doc: Document): string[] {
  const all = pages.flatMap((p) => [typeof p.waitFor === 'object' ? p.waitFor.sel : p.waitFor, p.row, p.data?.start,
    ...Object.values(p.fields).flatMap((sources) => (sources ?? []).flatMap((s) => [s.sel, s.closest, s.pair?.label, s.pair?.value]))]);
  const empty = doc.createDocumentFragment();
  return [...new Set(all)].filter((sel): sel is string => {
    if (!sel) return false;
    try { empty.querySelector(sel); return false; } catch { return true; }
  });
}

export function waitForSelector(doc: Document, sel: string, timeout = 8000): Promise<boolean> {
  return new Promise((resolve) => {
    if (doc.querySelector(sel)) return resolve(true);
    const t0 = Date.now();
    const id = setInterval(() => {
      if (doc.querySelector(sel)) { clearInterval(id); resolve(true); }
      else if (Date.now() - t0 > timeout) { clearInterval(id); resolve(false); }
    }, 150);
  });
}

/** The row's page data, or nothing. The page can change between the two reads, so the row's link, name and order number must be the same in both. */
function ownData(page: Page, ctx: Ctx, data: PageDataRow | undefined): Ctx['data'] {
  if (!data || data.link !== rowLink(ctx.root as Element)) return undefined;
  const shows = (field: 'name' | 'orderId') => (page.fields[field] ? String(readField(field, page.fields[field], ctx) ?? '') : ''), { name, orderId } = data.values ?? {}; // the page can answer anything
  return typeof name === 'string' && name.trim() && nameFits(name, shows('name')) && (orderId === undefined || String(orderId) === shows('orderId')) ? data.values : undefined;
}

/** Run one adapter page. Item mode returns one record, cart and orders mode one per row that has a name or url. data: one for each row. */
export function runPage(page: Page, doc: Document, url: string, site?: string, data?: PageDataRow[]): Partial<Extracted>[] {
  if (page.type === 'item') return [runFields(page.fields, { doc, url, root: doc, site })];
  return [...doc.querySelectorAll(page.row!)]
    .map((row, i) => {
      const ctx: Ctx = { doc, url, root: row, site };
      return runFields(page.fields, data ? { ...ctx, data: ownData(page, ctx, data[i]) } : ctx);
    })
    .filter((r) => r.name || r.url);
}

export const fill = (p: Partial<Extracted>): Extracted => ({ ...emptyExtracted(), ...p });
