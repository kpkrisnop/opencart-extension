import type { Adapter } from './adapter-schema';
import { fill, findPage, runPage, waitForSelector } from './engine';
import { genericExtract } from './generic';
import { REQUIRED_FIELDS, type Extracted } from './extracted';

export interface ExtractResult {
  mode: 'item' | 'cart';
  site: string;
  pageUrl: string;
  /** "aliexpress.com@3", or "generic" when no adapter matched. */
  source: string;
  verified: boolean;
  items: Extracted[];
  /** Required fields (name, price, url) that came back empty, per item. */
  missing: string[][];
}

export function siteOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return 'unknown'; }
}

/** Stable short hash for ids built from text (FNV-1a). */
export function hash(s: string): string {
  let h = 0x811c9dc5;
  for (const c of s) { h ^= c.codePointAt(0)!; h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}

const TRACKING = /^(utm_.*|fbclid|gclid|gbraid|wbraid|msclkid|ttclid|yclid|igshid|srsltid|mc_[ce]id|spm|scm|_ga|_gl)$/i;

/** The URL without ad and tracking parameters or an in-page #anchor. Other parameters and #/ routes can name the product, so they stay. */
export function cleanUrl(url: string): string {
  const [, base, query, frag] = url.match(/^([^?#]*)(?:\?([^#]*))?(#.*)?$/s)!;
  const kept = (query ?? '').split('&').filter((p) => p && !TRACKING.test(p.split('=')[0]!)).sort();
  return base + (kept.length ? '?' + kept.join('&') : '') + (/^#[!/]/.test(frag ?? '') ? frag : '');
}

function finalize(e: Extracted, pageUrl: string, mode: 'item' | 'cart'): Extracted {
  if (!e.url && mode === 'item') e.url = pageUrl;
  if (!e.productId && e.url) e.productId = 'u' + hash(cleanUrl(e.url));
  // A cart row without a link: without this every such row would get the same id and overwrite the last one.
  if (!e.productId && e.name) e.productId = 'n' + hash(e.name);
  if (e.image && !e.images.length) e.images = [e.image];
  // Nobody buys 0 or -2: the box is being edited. Unknown, so the popup asks.
  if (e.qty !== null && !(e.qty > 0)) e.qty = null;
  return e;
}

export interface ExtractOptions {
  /** Skip waitFor (tests run on static DOM). */
  noWait?: boolean;
}

/** Fallback chain: matching site adapter page, filled in by the generic extractor (item mode only). */
export async function extractPage(doc: Document, url: string, adapters: Adapter[], opts: ExtractOptions = {}): Promise<ExtractResult> {
  const hit = findPage(adapters, url);
  let mode: 'item' | 'cart' = 'item';
  let items: Extracted[];
  if (hit) {
    const { page } = hit;
    mode = page.type;
    const wf = page.waitFor;
    if (wf && !opts.noWait) {
      const sel = typeof wf === 'string' ? wf : wf.sel;
      await waitForSelector(doc, sel, typeof wf === 'string' ? undefined : wf.timeout);
    }
    const rows = runPage(page, doc, url);
    items = mode === 'item' ? rows.map((r) => fill({ ...stripNulls(genericExtract(doc, url)), ...r })) : rows.map(fill);
  } else {
    items = [fill(genericExtract(doc, url))];
  }
  items = items.map((e) => finalize(e, url, mode));
  return {
    mode,
    site: hit?.adapter.site ?? siteOf(url),
    pageUrl: url,
    source: hit ? `${hit.adapter.site}@${hit.adapter.version}` : 'generic',
    verified: hit ? hit.page.verified !== false : true,
    items,
    missing: items.map((e) => REQUIRED_FIELDS.filter((f) => e[f] === null || e[f] === '')),
  };
}

function stripNulls<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined)) as Partial<T>;
}
