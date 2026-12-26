import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { COMPARED, docFor, formatSite, listSites, loadAdapter, selectorProblems, testSite } from '../scripts/adapter-test-lib';
import { openLive } from '../scripts/live';
import { AdapterSchema } from '../src/lib/adapter-schema';
import { extractPage } from '../src/lib/extract';
import type { Extracted } from '../src/lib/extracted';
import { sanitizedHtml } from '../src/lib/report';

const USAGE = `opencart <command> <site>
  new <site> <domain>              create adapters/<site>.json (skeleton)
  validate <site>                  check the adapter against the schema
  test [site] [-v]                 run the adapter on every fixture of the site
  snapshot <site> <url> [name]     save a public page as a fixture (--wait=ms, --force to overwrite)`;

const flags = process.argv.slice(2).filter((a) => a.startsWith('-'));
const [cmd, site, a3, a4] = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const die = (msg: string, code = 2): never => { console.error(msg); process.exit(code); };
const safe = (s: string, what: string) => (/^[a-z0-9][\w-]*$/i.test(s) ? s : die(`bad ${what}: ${s} (letters, digits, - and _ only)`));

function validate(name: string) {
  let json: unknown;
  try { json = JSON.parse(readFileSync(join('adapters', name + '.json'), 'utf8')); } catch (e) { return die(`adapters/${name}.json: ${(e as Error).message}`, 1); }
  const r = AdapterSchema.safeParse(json);
  const bad = r.success ? selectorProblems(r.data) : [];
  if (bad.length) return die(bad.join('\n'), 1);
  if (r.success) return console.log(`VALID adapters/${name}.json (${r.data.pages.map((p) => p.type).join(', ')})`);
  for (const i of r.error.issues) console.error(`${i.path.join('.') || '(root)'}: ${i.message}`);
  process.exit(1);
}

async function test(names: string[]) {
  let ok = true;
  for (const n of names) {
    const r = await testSite('.', n);
    console.log(formatSite(r, flags.includes('-v')));
    ok &&= r.ok;
  }
  process.exit(ok ? 0 : 1);
}

function create(name: string, domain: string) {
  const path = join('adapters', name + '.json');
  if (existsSync(path)) die(path + ' already exists', 1);
  const host = domain.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
  const re = '^https://(www\\.)?' + host.replace(/\./g, '\\.');
  writeFileSync(path, JSON.stringify({
    $schema: './schema.json', site: host, version: 1,
    pages: [
      { type: 'item', match: re + '/product/', verified: false, notes: 'Skeleton: fix match, add sources.',
        fields: { productId: [{ from: 'jsonld', path: 'sku' }], name: [{ from: 'jsonld', path: 'name' }, { from: 'css', sel: 'h1' }], price: [{ from: 'jsonld', path: 'offers.price' }] } },
      { type: 'cart', match: re + '/cart', verified: false, notes: 'Skeleton: fix match, row and selectors.', row: '.cart-item',
        fields: { name: [{ from: 'css', sel: 'a' }], url: [{ from: 'css', sel: 'a', attr: 'href' }], price: [{ from: 'css', sel: '.price' }], qty: [{ from: 'css', sel: 'input', attr: 'value' }] } },
    ],
  }, null, 2) + '\n');
  console.log('wrote ' + path);
}

const REQUIRED = ['name', 'price', 'currency', 'qty', 'url', 'productId'];
const stub = (e: Extracted) => Object.fromEntries(COMPARED.filter((k) => k in e).map((k) => [k, { value: e[k], required: REQUIRED.includes(k) || (k === 'variants' && !!e.variants.length) }]));

async function snapshot(name: string, url: string, fixture: string) {
  const base = join('fixtures', name, fixture);
  if (existsSync(base + '.html') && !flags.includes('--force')) die(base + '.html exists; pick another name or pass --force', 1);
  const wait = Number(flags.find((f) => f.startsWith('--wait='))?.slice(7) ?? 6000);
  const live = await openLive(url, { wait });
  if (live.blocked) return die(`BOT CHECK at ${live.finalUrl}: stop testing this site. Capture with "Report a problem" from a normal browser instead.`, 3);
  const html = sanitizedHtml(docFor(live.html, live.finalUrl));
  const adapters = existsSync(join('adapters', name + '.json')) ? [loadAdapter('.', name)] : [];
  const r = await extractPage(docFor(html, live.finalUrl), live.finalUrl, adapters, { noWait: true });
  mkdirSync(join('fixtures', name), { recursive: true });
  writeFileSync(base + '.html', html);
  writeFileSync(base + '.meta.json', JSON.stringify({ url: live.finalUrl, capturedAt: new Date().toISOString() }, null, 2) + '\n');
  writeFileSync(base + '.expected.json', JSON.stringify(r.mode === 'item' ? stub(r.items[0]!) : r.items.map(stub), null, 2) + '\n');
  console.log(`wrote ${base}.{html,meta.json,expected.json} (extracted by ${r.source})`);
  console.log('NEXT: expected.json holds what the extractor SAW, not the truth. Correct every value by hand against the page.');
  try { execFileSync('bash', ['scripts/privacy-grep.sh'], { stdio: 'inherit' }); } catch { process.exit(1); }
}

if (cmd === 'test') await test(site ? [safe(site, 'site')] : listSites('.'));
else if (!cmd || !site) die(USAGE);
else if (cmd === 'validate') validate(safe(site, 'site'));
else if (cmd === 'new' && a3) create(safe(site, 'site'), a3);
else if (cmd === 'snapshot' && a3) await snapshot(safe(site, 'site'), a3, safe(a4 ?? 'item-1', 'fixture name'));
else die(USAGE);
