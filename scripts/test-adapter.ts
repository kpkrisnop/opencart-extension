/** npm run test:adapter -- <site> [site...] [-v]   (no site = every adapter) */
import { formatSite, listSites, testSite } from './adapter-test-lib';

const args = process.argv.slice(2);
const verbose = args.includes('-v') || args.includes('--verbose');
const root = process.cwd();
const sites = args.filter((a) => !a.startsWith('-'));
let failed = 0, passed = 0;
for (const site of sites.length ? sites : listSites(root)) {
  const r = await testSite(root, site);
  console.log(formatSite(r, verbose));
  passed += r.results.filter((x) => x.ok).length;
  failed += r.results.filter((x) => !x.ok).length + (r.schemaError ? 1 : 0);
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
