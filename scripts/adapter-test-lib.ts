import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import { parseAdapter, type Adapter } from '../src/lib/adapter-schema';
import { badSelectors } from '../src/lib/engine';
import { extractPage } from '../src/lib/extract';
import type { Extracted } from '../src/lib/extracted';

/** Fields compared against expected.json. */
export const COMPARED = ['name', 'price', 'currency', 'originalPrice', 'image', 'variants', 'specs', 'qty', 'seller', 'url', 'productId', 'orderId', 'orderSeen', 'orderStatus', 'orderDone'] as const;
type Expected = Record<string, { value: unknown; required: boolean }>;

export interface FixtureResult { fixture: string; ok: boolean; problems: string[]; notes: string[] }
export interface SiteResult { site: string; ok: boolean; results: FixtureResult[]; schemaError?: string; unverifiedPages: string[] }

const norm = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : v);
const empty = (v: unknown) => v === null || v === undefined || v === '' || (typeof v === 'object' && !Object.keys(v).length);
/** Variants (a list, order counts) and specs (by name) as named parts, so a difference names its entry. */
function parts(field: string, v: any): Map<string, string> {
  const norms = (s: unknown) => String(norm(s ?? null));
  return new Map(field === 'variants' ? ((v ?? []) as any[]).map((x, i) => [`variants[${i}]`, JSON.stringify([norm(x.name), norm(x.value)])]) : Object.entries(v ?? {}).map(([k, x]) => [`specs[${JSON.stringify(norms(k))}]`, norms(x)]));
}
function same(field: string, a: unknown, b: unknown): boolean {
  if (typeof a === 'number' || typeof b === 'number') return Math.abs(Number(a) - Number(b)) < 0.005;
  if (field === 'url' && typeof a === 'string' && typeof b === 'string') {
    try { return decodeURI(a) === decodeURI(b); } catch { /* fall through */ }
  }
  return norm(a) === norm(b);
}

/** Required: must equal expected (null expected = must be empty). Optional: empty is fine, a value must equal expected (anything goes when expected is null). */
export function compare(actual: Extracted, expected: Expected, prefix = ''): { problems: string[]; notes: string[] } {
  const problems: string[] = [];
  const notes: string[] = [];
  for (const f of COMPARED) {
    const exp = expected[f];
    if (!exp) continue;
    const got = (actual as any)[f];
    const show = (v: unknown) => JSON.stringify(v ?? null);
    if ((f === 'variants' || f === 'specs') && !empty(exp.value) && (exp.required || !empty(got))) {
      const want = parts(f, exp.value), have = parts(f, got);
      for (const k of new Set([...want.keys(), ...have.keys()]))
        if (want.get(k) !== have.get(k)) problems.push(`${prefix}${k}: expected ${want.get(k) ?? 'nothing'}, got ${have.get(k) ?? 'nothing'}`);
      continue;
    }
    if (exp.required) {
      if (empty(exp.value) ? !empty(got) : !same(f, got, exp.value)) problems.push(`${prefix}${f}: expected ${show(exp.value)}, got ${show(got)}`);
    } else if (!empty(got)) {
      if (empty(exp.value)) notes.push(`${prefix}${f}: extra value ${show(got)} (expected null, allowed)`);
      else if (!same(f, got, exp.value)) problems.push(`${prefix}${f} (optional): expected ${show(exp.value)} or empty, got ${show(got)}`);
    }
  }
  return { problems, notes };
}

export function loadAdapter(root: string, site: string): Adapter {
  return parseAdapter(JSON.parse(readFileSync(join(root, 'adapters', site + '.json'), 'utf8')));
}

export function docFor(html: string, url: string): Document {
  // Silence jsdom CSS parse noise from captured pages.
  return new JSDOM(html, { url, virtualConsole: new VirtualConsole() }).window.document;
}

/** Selectors no browser accepts, which the schema lets through. */
export const selectorProblems = (a: Adapter) => badSelectors(a.pages, new JSDOM('').window.document).map((sel) => `bad selector: ${sel}`);

export async function testFixture(root: string, site: string, name: string, adapter: Adapter): Promise<FixtureResult> {
  const dir = join(root, 'fixtures', site);
  const meta = JSON.parse(readFileSync(join(dir, name + '.meta.json'), 'utf8'));
  const expected = JSON.parse(readFileSync(join(dir, name + '.expected.json'), 'utf8'));
  const doc = docFor(readFileSync(join(dir, name + '.html'), 'utf8'), meta.url);
  // What readPageData would give: an array with one entry for each row.
  const data = join(dir, name + '.data.json'), rows = existsSync(data) ? JSON.parse(readFileSync(data, 'utf8')) : undefined;
  const r = await extractPage(doc, meta.url, [adapter], { noWait: true, ...(rows && { data: { source: `${adapter.site}@${adapter.version}`, rows } }) });
  const res: FixtureResult = { fixture: `${site}/${name}`, ok: true, problems: [], notes: [] };
  for (const f of r.failed ?? []) res.problems.push(`${f.source} stopped with an error: ${f.error}`);
  if (r.source === 'generic' && !r.failed) res.problems.push(`no page in the adapter matches ${meta.url}`);
  const exps: Expected[] = Array.isArray(expected) ? expected : [expected];
  if (Array.isArray(expected) && r.mode === 'item') res.problems.push(`expected a cart or orders page, adapter matched a ${r.mode} page`);
  if (r.items.length !== exps.length) res.problems.push(`rows: expected ${exps.length}, got ${r.items.length}`);
  exps.forEach((exp, i) => {
    const got = r.items[i];
    if (!got) return;
    const c = compare(got, exp, exps.length > 1 ? `row ${i + 1} ` : '');
    res.problems.push(...c.problems);
    res.notes.push(...c.notes);
  });
  res.ok = !res.problems.length;
  return res;
}

export function fixtureNames(root: string, site: string): string[] {
  const dir = join(root, 'fixtures', site);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.html'))
    .map((f) => f.slice(0, -5))
    .filter((n) => existsSync(join(dir, n + '.expected.json')) && existsSync(join(dir, n + '.meta.json')))
    .sort();
}

export async function testSite(root: string, site: string): Promise<SiteResult> {
  let adapter: Adapter;
  try { adapter = loadAdapter(root, site); } catch (e) {
    return { site, ok: false, results: [], schemaError: String(e), unverifiedPages: [] };
  }
  const bad = selectorProblems(adapter);
  if (bad.length) return { site, ok: false, results: [], schemaError: bad.join('\n'), unverifiedPages: [] };
  const results: FixtureResult[] = [];
  for (const n of fixtureNames(root, site)) results.push(await testFixture(root, site, n, adapter));
  const unverifiedPages = adapter.pages.filter((p) => p.verified === false).map((p) => `${p.type} (${p.match})`);
  return { site, ok: results.every((r) => r.ok), results, unverifiedPages };
}

export function listSites(root: string): string[] {
  return readdirSync(join(root, 'adapters')).filter((f) => f.endsWith('.json') && !f.startsWith('_') && f !== 'schema.json' && f !== 'index.json').map((f) => f.slice(0, -5)).sort();
}

/** adapters/index.json: what the extension reads to find newer adapters. */
export const adapterIndex = (root: string) => ({
  adapters: listSites(root).map((name) => { const { site, version } = loadAdapter(root, name); return { file: name + '.json', site, version }; }),
});

export function formatSite(r: SiteResult, verbose = false): string {
  const out: string[] = [];
  if (r.schemaError) out.push(`INVALID adapters/${r.site}.json\n  ${r.schemaError.replace(/\n/g, '\n  ')}`);
  for (const f of r.results) {
    out.push(`${f.ok ? 'PASS' : 'FAIL'} ${f.fixture}`);
    for (const p of f.problems) out.push(`  - ${p}`);
    if (verbose) for (const n of f.notes) out.push(`  note: ${n}`);
  }
  if (!r.results.length && !r.schemaError) out.push(`(no fixtures for ${r.site})`);
  for (const u of r.unverifiedPages) out.push(`UNVERIFIED ${r.site} ${u}: no fixture, written from known DOM patterns`);
  return out.join('\n');
}
