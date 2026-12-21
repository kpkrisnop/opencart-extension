import '@fontsource-variable/geist';
import '@/ui/app.css';
import './style.css';
import { setNotionColors } from '@/lib/choices';
import { getYourName, setYourName } from '@/lib/db';
import { send } from '@/lib/messages';
import { adoptDatabase, clearConfig, createDatabase, explain, getConfig, searchTargets, setConfig, testToken, type Target } from '@/sinks/notion';
import { startOver, type SyncReport } from '@/sinks/sync';
import { mountSync } from '@/ui/sync';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const msg = $('msg'), tokenIn = $<HTMLInputElement>('token'), pageSel = $<HTMLSelectElement>('page'), dbSel = $<HTMLSelectElement>('db');

/** Run one action: button disabled meanwhile, errors shown in plain text (never the token). */
async function act(btn: HTMLButtonElement, busy: string, fn: () => Promise<string>) {
  btn.disabled = true;
  msg.textContent = busy;
  try { msg.textContent = await fn(); } catch (e) { msg.textContent = explain(e); }
  btn.disabled = false;
}

async function render() {
  const c = await getConfig();
  $('state').textContent = !c?.token ? 'Not connected.' : c.dataSourceId ? `Connected. Sharing the list in "${c.databaseName}".` : 'Token saved. Choose where to save.';
  tokenIn.value = '';
  tokenIn.placeholder = c?.token ? `saved (ends in ${c.token.slice(-4)})` : '';
  $('target').hidden = !c?.token;
  $('sync').hidden = !c?.token;
  $<HTMLButtonElement>('sync-all').disabled = !c?.dataSourceId;
}

const fill = (s: HTMLSelectElement, ts: Target[], none: string) =>
  s.replaceChildren(...(ts.length ? ts.map((t) => new Option(t.title, t.id)) : [new Option(none, '')]));

async function loadTargets(token: string) {
  fill(pageSel, await searchTargets(token, 'page'), 'No page is shared with this key');
  fill(dbSel, await searchTargets(token, 'data_source'), 'No database is shared with this key');
}

$('token-form').addEventListener('submit', (e) => {
  e.preventDefault();
  act(document.querySelector('[data-testid=connect]')!, 'Checking the token…', async () => {
    const old = await getConfig();
    const token = tokenIn.value.trim() || old?.token;
    if (!token) throw new Error('Paste the token first.');
    const ws = await testToken(token);
    if (old && !(await getConfig())) throw new Error('Disconnected.');
    await setConfig(old?.token === token ? old : { token });
    await render();
    await loadTargets(token);
    return `Connected to ${ws}.`;
  });
});

/** The error itself is in the status line above. */
function report(r: SyncReport | { error: string } | null): string {
  if (!r) throw new Error('Notion is not set up.');
  if (!('synced' in r)) throw new Error(r.error);
  return `Synced ${r.synced}.${r.waiting ? ` ${r.waiting} waiting, sent with the next sync.` : ''}`;
}

const choose = (btn: string, sel: HTMLSelectElement, need: string, fn: (token: string, t: Target) => ReturnType<typeof adoptDatabase>) =>
  $(btn).addEventListener('click', () => act($<HTMLButtonElement>(btn), 'Setting up the database…', async () => {
    const c = await getConfig();
    if (!c || !sel.value) throw new Error(need);
    const target = await fn(c.token, { id: sel.value, title: sel.selectedOptions[0]!.text });
    // Disconnect may have been pressed meanwhile: do not store the deleted token again.
    if ((await getConfig())?.token !== c.token) throw new Error('Disconnected before the setup finished. Connect again to use the database.');
    await startOver(target.dataSourceId);
    await setConfig({ token: c.token, ...target });
    await render();
    msg.textContent = 'Ready. Loading the shared list, then sending your items…';
    return report(await send({ type: 'sync', full: true }));
  }));
choose('create', pageSel, 'In Notion, open a page, then ••• > Connections, and add your connection. Then press Connect again.', (token, t) => createDatabase(token, t.id));
choose('use', dbSel, 'In Notion, open the database, then ••• > Connections, and add your connection. Then press Connect again.', adoptDatabase);

$('sync-all').addEventListener('click', () => act($<HTMLButtonElement>('sync-all'), 'Syncing…', async () => report(await send({ type: 'sync', full: true }))));

$('disconnect').addEventListener('click', async () => {
  await clearConfig();
  await setNotionColors(null);
  await render();
  msg.textContent = 'Disconnected. The token is deleted from this browser. Your list stays here, and the Notion database is untouched.';
});

$('name-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $<HTMLInputElement>('name').value.trim();
  await setYourName(name);
  $('name-msg').textContent = name ? `Saved. New items say "added by ${name}".` : 'Saved. New items have no name.';
});
getYourName().then((name) => { $<HTMLInputElement>('name').value = name; });

$('sync-status').append(mountSync({ read: false }).el);
render();
getConfig().then((c) => c?.token && loadTargets(c.token).catch((e) => (msg.textContent = explain(e))));
