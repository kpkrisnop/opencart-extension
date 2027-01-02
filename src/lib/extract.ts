import type { Adapter } from './adapter-schema';
import { badSelectors, fill, findPage, runPage, waitForSelector } from './engine';
import { genericExtract } from './generic';
import { REQUIRED_FIELDS, type Extracted } from './extracted';
import type { PageDataAsk, PageDataRow } from './page-data';

type Mode = 'item' | 'cart' | 'orders';

export interface ExtractResult {
  /** orders: a row whose product is not certain has productId null. Nothing is made up there. */
  mode: Mode;
  site: string;
  pageUrl: string;
  /** "aliexpress.com@3", or "generic" when no adapter matched. */
  source: string;
  verified: boolean;
  items: Extracted[];
  /** Required fields (name, price, url) that came back empty, per item. */
  missing: string[][];
  /** Readers that stopped with an error on this page, so the next one was used. */
  failed?: { source: string; error: string }[];
  /** This page has data that only a script in the page's own world can read: give this to readPageData there, then read the page again with the answer. */
  ask?: PageDataAsk;
  /** orders: how many orders were left out, because they were cancelled, refunded or not paid. */
  leftOut?: number;
}

/** What the popup says when a reader failed, or ''. */
export function failedText(r: Pick<ExtractResult, 'source' | 'failed'>): string {
  if (!r.failed?.length) return '';
  const after = 'Check the values, and choose Report a problem so it can be fixed.';
  if (r.source === 'generic' && r.failed.some((f) => f.source === 'generic')) return `This page could not be read. ${after}`;
  return `${r.failed[0]!.source} does not work on this page. ${r.source === 'generic' ? 'The general reader' : r.source} was used instead. ${after}`;
}

/** The popup's line about where the values come from. */
export const sourceLabel = (r: Pick<ExtractResult, 'site' | 'source' | 'verified'>) => `${r.site} · ${r.source}${r.verified ? '' : ' (unverified)'}`;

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

function finalize(e: Extracted, pageUrl: string, mode: Mode): Extracted {
  if (!e.url && mode === 'item') e.url = pageUrl;
  if (!e.productId && e.url && mode !== 'orders') e.productId = 'u' + hash(cleanUrl(e.url));
  // A cart row without a link: without this every such row would get the same id and overwrite the last one.
  if (!e.productId && e.name && mode !== 'orders') e.productId = 'n' + hash(e.name);
  if (e.image && !e.images.length) e.images = [e.image];
  // Nobody buys 0 or -2: the box is being edited. Unknown, so the popup asks.
  if (e.qty !== null && !(e.qty > 0)) e.qty = null;
  return e;
}

export interface ExtractOptions {
  /** Skip waitFor (tests run on static DOM). */
  noWait?: boolean;
  /** Tried when the adapter from the first list fails: the ones that came with the program. */
  fallback?: Adapter[];
  /** What readPageData gave for the "ask" of this source. Another adapter does not get it. */
  data?: { source: string; rows: PageDataRow[] };
}

/** Fallback chain: the site's adapter, when that fails the one from opts.fallback, then the general reader. Item pages are filled in by the general reader. */
export async function extractPage(doc: Document, url: string, adapters: Adapter[], opts: ExtractOptions = {}): Promise<ExtractResult> {
  const failed: NonNullable<ExtractResult['failed']> = [];
  const fail = (source: string, e: unknown) => { if (!failed.some((f) => f.source === source)) failed.push({ source, error: String((e as Error)?.message ?? e) }); };
  const general = () => { try { return genericExtract(doc, url); } catch (e) { fail('generic', e); return {}; } };
  const result = (mode: Mode, items: Extracted[], hit?: NonNullable<ReturnType<typeof findPage>>, more?: Pick<ExtractResult, 'ask' | 'leftOut'>): ExtractResult => {
    items = items.map((e) => finalize(e, url, mode));
    return {
      mode,
      site: hit ? shopOf(hit.adapter, url) : siteOf(url),
      pageUrl: url,
      source: hit ? sourceOf(hit.adapter) : 'generic',
      verified: hit ? hit.page.verified !== false : true,
      items,
      missing: items.map((e) => REQUIRED_FIELDS.filter((f) => e[f] === null || e[f] === '')),
      ...(failed.length && { failed }),
      ...more,
    };
  };
  for (const list of [adapters, opts.fallback ?? []]) {
    const hit = findPage(list, url, doc);
    if (!hit) { if (failed.length) continue; break; } // no page for this address is an answer, not an error
    const { page } = hit, source = sourceOf(hit.adapter);
    if (failed.some((f) => f.source === source)) continue;
    try {
      const bad = badSelectors([page], doc);
      if (bad.length) throw new Error('bad selector: ' + bad.join(' | '));
      const wf = page.waitFor;
      if (wf && !opts.noWait) await waitForSelector(doc, typeof wf === 'string' ? wf : wf.sel, typeof wf === 'string' ? undefined : wf.timeout);
      const rows = runPage(page, doc, url, shopOf(hit.adapter, url), opts.data?.source === source ? opts.data.rows : undefined);
      if (page.type === 'orders') {
        const { leaveOut, done } = page.status!, out = rows.filter((r) => new RegExp(leaveOut, 'i').test(r.orderStatus ?? '')), use = rows.filter((r) => !out.includes(r));
        return result('orders', use.map((r) => fill({ ...r, orderDone: new RegExp(done, 'i').test(r.orderStatus ?? '') })), hit,
          { leftOut: new Set(out.map((r) => r.orderId ?? r)).size, ...(page.data && { ask: { row: page.row!, ...page.data } }) });
      }
      return result(page.type, page.type === 'item' ? rows.map((r) => fill({ ...stripNulls(general()), ...r })) : rows.map(fill), hit);
    } catch (e) { fail(source, e); }
  }
  return result('item', [fill(general())]);
}

/** The shop a page belongs to. On a platform that is the page's own domain. */
const shopOf = (a: Adapter, url: string) => (a.platform ? siteOf(url) : a.site);

const sourceOf = (a: Adapter) => `${a.site}@${a.version}`;

function stripNulls<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined)) as Partial<T>;
}
