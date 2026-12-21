/** Live smoke: run the current adapters/*.json on the rendered DOM of a real public page. No build needed.
 *  npm run smoke -- <url> [--headed] [--wait=ms]
 *  Exits 3 on a captcha / bot check: stop testing that site then. */
import { docFor, listSites, loadAdapter } from './adapter-test-lib';
import { openLive } from './live';
import { extractPage } from '../src/lib/extract';

const url = process.argv[2];
if (!url || url.startsWith('-')) { console.error('usage: npm run smoke -- <url> [--headed] [--wait=ms]'); process.exit(2); }
const wait = Number(process.argv.find((a) => a.startsWith('--wait='))?.slice(7) ?? 6000);
const live = await openLive(url, { wait, headed: process.argv.includes('--headed') });
if (live.blocked) { console.log(JSON.stringify({ url, finalUrl: live.finalUrl, botCheck: true })); process.exit(3); }
const adapters = listSites('.').map((s) => loadAdapter('.', s));
const r = await extractPage(docFor(live.html, live.finalUrl), live.finalUrl, adapters, { noWait: true });
console.log(JSON.stringify({ url, finalUrl: live.finalUrl, ...r }, null, 2));
