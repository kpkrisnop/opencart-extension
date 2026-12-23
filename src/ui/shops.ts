import './shops.css';
import type { Adapter } from '../lib/adapter-schema';
import { bundled, getShops, newest, SHOPS_KEY, type ShopProblem, type ShopsState } from '../lib/adapters';
import { badSelectors } from '../lib/engine';
import { send } from '../lib/messages';
import { when } from './sync';

export interface ShopRow { site: string; item: string; cart: string; version: string; problem: string }

function reads(a: Adapter | undefined, type: 'item' | 'cart'): string {
  const pages = a?.pages.filter((p) => p.type === type) ?? [];
  return !pages.length ? 'no' : pages.some((p) => p.verified !== false) ? 'yes' : 'not checked';
}

function problemText({ version, why }: ShopProblem, a: Adapter | undefined): string {
  if (why === 'newer') return 'Update OpenCart to use the newest version';
  if (why === 'late') return `Version ${version} is not there yet. OpenCart tries again within an hour.`;
  if (why === 'unreachable') return `Version ${version} could not be downloaded. OpenCart tries again within an hour.`;
  const now = a ? `Version ${a.version} stays in use.` : 'The general reader is used.';
  return `Version ${version} does not work. ${now}`;
}

/** Every shop with its own adapter, and shops whose first version could not be used. doc: to try the selectors of downloaded ones, which the worker cannot. */
export function shopRows(own: Adapter[], st: ShopsState, doc: Document = document): ShopRow[] {
  const use = new Map(newest(own, st.downloaded).map((a) => [a.site, a]));
  return [...new Set([...use.keys(), ...Object.keys(st.problems)])].sort().map((site) => {
    const a = use.get(site), p = st.problems[site];
    const old = own.find((o) => o.site === site);
    const fails = a && a !== old && badSelectors(a.pages, doc).length ? `Version ${a.version} has an error. Where it fails, ${old ? `version ${old.version}` : 'the general reader'} is used.` : '';
    // An update of OpenCart itself can bring the version that was refused before.
    return { site, item: reads(a, 'item'), cart: reads(a, 'cart'), version: a ? String(a.version) : 'none', problem: p && p.version > (a?.version ?? 0) ? problemText(p, a) : fails };
  });
}

/** The table of shops, the last check and "Update shops". */
export function mountShops(table: HTMLTableSectionElement, button: HTMLButtonElement, status: HTMLElement) {
  async function draw() {
    const st = await getShops();
    table.replaceChildren(...shopRows(bundled, st).map((r) => {
      const tr = document.createElement('tr'), name = document.createElement('th');
      tr.dataset.testid = 'shop';
      name.scope = 'row';
      name.textContent = r.site;
      if (r.problem) {
        const note = document.createElement('span');
        note.className = 'problem';
        note.textContent = r.problem;
        name.append(note);
      }
      tr.append(name, ...[r.item, r.cart, r.version].map((text) => { const td = document.createElement('td'); td.textContent = text; return td; }));
      return tr;
    }));
    if (!button.disabled) status.textContent = st.at ? `Last check: ${when(new Date(st.at).toISOString())}. ${st.result ?? ''}` : 'Not checked yet.';
  }
  button.onclick = async () => {
    button.disabled = true;
    status.textContent = 'Checking for updates…';
    const failed = await send({ type: 'update-shops' }).then((r) => r?.error, (e) => String(e));
    button.disabled = false;
    await draw();
    if (failed) status.textContent = `The check did not finish. Try again. (${failed})`;
  };
  browser.storage.onChanged.addListener((changes) => { if (SHOPS_KEY in changes) draw(); });
  draw();
}
