import '@fontsource-variable/geist';
import '@/ui/app.css';
import './style.css';
import { adoptDatabase, createDatabase, explain, getConfig, type Target } from '@/sinks/notion';
import { act as run, connector, syncAll, type Found } from '@/ui/connect';
import { mountName } from '@/ui/name';
import { mountShops } from '@/ui/shops';
import { mountSync } from '@/ui/sync';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const msg = $('msg'), tokenIn = $<HTMLInputElement>('token'), pageSel = $<HTMLSelectElement>('page'), dbSel = $<HTMLSelectElement>('db');
const act = (btn: HTMLButtonElement, busy: string, fn: () => Promise<string | null>) => run(btn, msg, busy, fn);

/** typed: keep the key field, someone may have pasted a key before the first answer. */
async function render(typed = false) {
  const c = await getConfig();
  $('state').textContent = !c?.token ? 'Not connected.' : c.dataSourceId ? `Connected. Sharing the list in "${c.databaseName}".` : 'Token saved. Choose where to save.';
  if (!typed) tokenIn.value = '';
  tokenIn.placeholder = c?.token ? `saved (ends in ${c.token.slice(-4)})` : '';
  $('target').hidden = !c?.token;
  $('sync').hidden = !c?.token;
  $<HTMLButtonElement>('sync-all').disabled = !c?.dataSourceId;
}

const LISTS = {
  data_source: { sel: dbSel, looking: 'Looking for databases…', failed: 'The databases could not be read. Press Connect again.', none: 'No database is shared with this key' },
  page: { sel: pageSel, looking: 'Looking for pages…', failed: 'The pages could not be read. Press Connect again.', none: 'No page is shared, and none is needed' },
};
const found: Record<keyof typeof LISTS, Found> = { data_source: 'looking', page: 'looking' };
const notion = connector({
  kinds: ['data_source', 'page'],
  show(kind, f) {
    found[kind] = f;
    const { sel, ...text } = LISTS[kind], list = Array.isArray(f) ? f : [];
    // One is taken as it is. With several nobody should set up the wrong one by pressing the button.
    const first = typeof f === 'string' ? text[f] : !list.length ? text.none : list.length > 1 ? 'Choose…' : null;
    sel.replaceChildren(...(first ? [new Option(first, '')] : []), ...list.map((t) => new Option(t.title, t.id)));
  },
  stored: render,
  say: (news) => { msg.textContent = explain(news); },
});

$('token-form').addEventListener('submit', (e) => {
  e.preventDefault();
  act(document.querySelector('[data-testid=connect]')!, 'Checking the token…', async () => {
    const ws = await notion.connect(tokenIn.value);
    return ws && `Connected to ${ws}.`;
  });
});

/** The error itself is in the status line above. */
const report = async () => { const r = await syncAll(); return `Synced ${r.synced}.${r.waiting ? ` ${r.waiting} waiting, sent with the next sync.` : ''}`; };

const choose = (btn: string, kind: keyof typeof LISTS, need: string, make: (token: string, t: Target) => ReturnType<typeof adoptDatabase>) =>
  $(btn).addEventListener('click', () => act($<HTMLButtonElement>(btn), 'Setting up the database…', async () => {
    const { sel, failed } = LISTS[kind];
    const f = found[kind];
    if (!sel.value) throw new Error(f === 'looking' ? 'OpenCart is still looking. Wait a moment, then try again.' : f === 'failed' ? failed : f?.length ? 'Choose one from the list first.' : need);
    if (!(await notion.use({ id: sel.value, title: sel.selectedOptions[0]!.text }, make))) return null;
    msg.textContent = 'Ready. Loading the shared list, then sending your items…';
    return report();
  }));
choose('create', 'page', 'No page is shared with this key. Use an existing database, or in Notion open a page, then ••• > Connections, and add your connection. Then press Connect again.', (token, t) => createDatabase(token, t.id));
choose('use', 'data_source', 'In Notion, open the database, then ••• > Connections, and add your connection. Then press Connect again.', adoptDatabase);

$('sync-all').addEventListener('click', () => act($<HTMLButtonElement>('sync-all'), 'Syncing…', report));

$('disconnect').addEventListener('click', async () => {
  await notion.disconnect();
  msg.textContent = 'Disconnected. The token is deleted from this browser. Your list stays here, and the Notion database is untouched.';
});

mountName($<HTMLFormElement>('name-form'), $('name-msg'));
$('sync-status').append(mountSync({ read: false }).el);
mountShops($<HTMLTableSectionElement>('shops'), $<HTMLButtonElement>('update-shops'), $('shops-status'));
render(true);
notion.resume();
