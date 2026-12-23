import '@/ui/base.css';
import '@/ui/forms.css';
import './style.css';
import { getYourName } from '@/lib/db';
import { explain, getConfig, NotionError, type Target } from '@/sinks/notion';
import type { Message } from '@/lib/messages';
import { act, connector, syncAll, type Found } from '@/ui/connect';
import { mountName } from '@/ui/name';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const msg = $('msg'), tokenIn = $<HTMLInputElement>('token'), foundBox = $('found');
const ways = [...document.querySelectorAll<HTMLInputElement>('[name=way]')];
const way = () => ways.find((w) => w.checked)?.value;
const SKIPPED = 'welcomeSkipped';

/** A done step that is open again. */
let again = 0;
let shared = false;
/** What is stored decides which step is open, so the page goes on where it was left. */
async function draw() {
  const name = await getYourName(), c = await getConfig();
  shared = !!c?.token && !!c.dataSourceId;
  if (shared && again === 2) again = 0; // connected in Settings meanwhile
  const skipped = !!(await browser.storage.local.get(SKIPPED))[SKIPPED];
  const done = [!!name, shared || skipped, false], now = done.indexOf(false) + 1;
  done.forEach((d, i) => { $('step-' + (i + 1)).dataset.state = i + 1 === now || i + 1 === again ? 'now' : d ? 'done' : 'later'; });
  playDemo(now === 3 && !again);
  $('name-done').textContent = name;
  $('list-done').textContent = shared ? `Sharing the list "${c!.databaseName}".` : 'Only on this computer for now. You can share it later.';
  $('change-list').hidden = shared;
  $('list-settings').hidden = !shared;
  tokenIn.placeholder = c?.token ? 'saved' : '';
  if (!shared) $('sync-msg').textContent = '';
  if (c?.token && !shared && !way()) { ways[0]!.checked = true; drawWay(); }
}
const calm = matchMedia('(prefers-reduced-motion: reduce)');
/** The demo runs by itself while its step is open. Not for someone who asked for less motion: they see a still and can press play. */
let demoOpen = false;
function playDemo(on: boolean) {
  if (on === demoOpen) return; // drawn again: someone who paused it keeps it paused
  demoOpen = on;
  const demo = $<HTMLVideoElement>('demo');
  if (!on || calm.matches) demo.pause();
  else demo.play().catch(() => {}); // the still stays
}
calm.addEventListener('change', () => { if (calm.matches) $<HTMLVideoElement>('demo').pause(); });
/** After an answer: the next step opens, and a keyboard or screen reader goes on there. */
async function next() {
  again = 0;
  await draw();
  const now = document.querySelector<HTMLElement>('[data-state=now]');
  // Someone quick may already be there: the stored name opens the step before this runs.
  if (now && !now.contains(document.activeElement)) now.querySelector('h2')!.focus();
}
async function reopen(step: number, field: HTMLElement) {
  again = step;
  await draw();
  field.focus();
}

const countAgain = mountName($<HTMLFormElement>('name-form'), $('name-msg'), next, (n) => {
  $('name-left').textContent = n ? `${n} older ${n === 1 ? 'item here has' : 'items here have'} no name. If you saved ${n === 1 ? 'it' : 'them'}, click Change.` : '';
});
$('change-name').onclick = () => { $('name-msg').textContent = ''; reopen(1, $('opencart-your-name')); };
$('change-list').onclick = async () => {
  await reopen(2, ways.find((w) => w.checked) ?? ways[0]!);
  if (!found) notion.resume(true); // a key entered in Settings
};

function drawWay() {
  const w = way();
  $('way-none').hidden = w !== 'none';
  $('way-new').hidden = $('pictures').hidden = w !== 'new';
  $('key').hidden = w !== 'have' && w !== 'new';
  showFound();
}
for (const w of ways) w.onchange = drawWay;

let found: Found | null = null;
const LOOKING = 'Looking for the lists this key opens…';
const notion = connector({
  kinds: ['data_source'],
  show(_, f) {
    found = f;
    if (f === 'looking') msg.textContent = LOOKING;
    else if (msg.textContent === LOOKING) msg.textContent = '';
    showFound();
  },
  stored: draw,
  say: (news) => { msg.textContent = explain(plain(news)); },
  draft: true,
});

/** Names come from Notion: set as text. */
function showFound() {
  const p = (text: string) => Object.assign(document.createElement('p'), { textContent: text });
  const button = (text: string, cls: string, testid: string, onclick: (b: HTMLButtonElement) => void) => {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'btn ' + cls, textContent: text, onclick: () => onclick(b) });
    b.dataset.testid = testid;
    return b;
  };
  foundBox.hidden = !Array.isArray(found);
  if (!Array.isArray(found)) return;
  if (!found.length) {
    foundBox.replaceChildren(
      p(way() === 'new' ? 'The key works, but it cannot open a database yet. In Notion, open your database, then ••• > Connections, and add your connection.'
        : 'The key works, but it cannot open a list yet. Ask the person who gave it to you to add the connection to the database in Notion.'),
      button('Look again', 'secondary', 'look-again', (b) => connect(b, '')));
  } else if (found.length === 1) {
    const [only] = found as [Target];
    foundBox.replaceChildren(p('The key works. It opens this list:'), button(`Use "${only.title}"`, 'primary', 'use', (b) => use(b, only)));
  } else {
    const all = found, select = document.createElement('select'), line = document.createElement('div'), label = document.createElement('label');
    select.id = 'db';
    select.className = 'field';
    select.dataset.testid = 'db';
    select.append(new Option('Choose…', ''), ...all.map((t) => new Option(t.title, t.id)));
    label.htmlFor = 'db';
    label.textContent = 'The key opens several databases. Which one is the shopping list?';
    line.className = 'line';
    line.append(select, button('Use this one', 'primary', 'use', (b) => {
      const t = all.find((x) => x.id === select.value);
      if (t) return use(b, t);
      msg.textContent = 'Choose the shopping list first.';
      select.focus();
    }));
    foundBox.replaceChildren(label, line);
  }
}

/** Settings is not where the key is entered now. */
const plain = (e: unknown) => (e instanceof NotionError && e.status === 401 ? new Error('Notion does not accept this key. Check that you copied all of it, then paste it again.') : e);
const plainly = (e: unknown) => { throw plain(e); };
const connect = (btn: HTMLButtonElement, typed: string) => act(btn, msg, 'Checking the key…', async () => {
  const ws = await notion.connect(typed).catch(plainly);
  if (ws === null) return null;
  tokenIn.value = '';
  foundBox.querySelector<HTMLElement>('select, button')?.focus();
  return '';
});
$('key-form').addEventListener('submit', (e) => {
  e.preventDefault();
  connect(document.querySelector('[data-testid=connect]')!, tokenIn.value);
});

const use = (btn: HTMLButtonElement, t: Target) => act(btn, msg, 'Setting up the list…', async () => {
  if (!(await notion.use(t).catch(plainly))) return null;
  await next();
  const say = $('sync-msg');
  say.textContent = 'Loading the shared list. This can take a few minutes. You can go on.';
  syncAll().then((r) => r.error ?? `The list is loaded: ${r.synced} item${r.synced === 1 ? '' : 's'}.`, explain).then((text) => {
    if (shared) say.textContent = text; // else: disconnected meanwhile
    countAgain();
  });
  return '';
});

$('skip').onclick = async () => {
  notion.stop();
  // A key entered here and not used is taken away. One from Settings stays.
  if ((await getConfig())?.draft) await notion.disconnect();
  found = null;
  showFound();
  tokenIn.value = msg.textContent = '';
  await browser.storage.local.set({ [SKIPPED]: true });
  await next();
};

browser.storage.onChanged.addListener((changes) => { if ('yourName' in changes) draw(); });
// "Start onboarding" in the popup, while this page is already in front.
browser.runtime.onMessage.addListener((m: Message) => { if (m.type === 'enter-name') $('opencart-your-name').focus(); });
draw().then(() => { if ($('step-1').dataset.state === 'now') $('opencart-your-name').focus(); });
notion.resume();
