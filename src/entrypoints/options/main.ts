import '@/ui/base.css';
import '@/ui/forms.css';
import './style.css';
import { addList, getLists, LIST_COLORS, LISTS_KEY, MAIN, type List, type ListColor, type ListId } from '@/lib/lists';
import { send } from '@/lib/messages';
import { KEYS, learnWorkspaces, overview } from '@/sinks/keys';
import { explain, getStop } from '@/sinks/notion';
import { followInfo, listOfPage, listQuery, wear } from '@/ui/lists';
import { mountName } from '@/ui/name';
import { mountNewestCheck } from '@/ui/newest';
import { mountShops } from '@/ui/shops';
import { mountUpdate } from '@/ui/update';
import { keyCard } from './key-card';
import { colorField, listCard, type Page } from './list-card';
import { button, el, keyForm, nameField, put } from './parts';

// Settings: one card for each list and for each Notion key. They unfold in place, and the page never loads again by itself.

// A form sent before the page has read its storage must not load the page again.
addEventListener('submit', (e) => e.preventDefault());

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const listsMsg = $('lists-msg'), keysMsg = $('keys-msg'), addBtn = $<HTMLButtonElement>('add-list'), addKeyBtn = $<HTMLButtonElement>('add-key');
const query = new URLSearchParams(location.search).get('list');
/** The list that was on the screen before. */
const from = await listOfPage();

const lists = new Map<ListId, ReturnType<typeof listCard>>(), keys = new Map<string, ReturnType<typeof keyCard>>();
let page: Page = { lists: [], keys: [], info: new Map() };

// ---- Drawing: cards stay the same elements, so that the cursor, what is being typed and the scroll position stay.

function draw() {
  for (const [id, card] of lists) if (!page.lists.some((l) => l.list.id === id)) {
    if (!card.removing) put(listsMsg, `"${names.get(id)}" was removed from this computer.`); // in another window
    card.el.remove();
    lists.delete(id);
  }
  for (const { list } of page.lists) {
    names.set(list.id, list.name);
    let card = lists.get(list.id);
    if (!card) {
      lists.set(list.id, (card = listCard(list, (name) => {
        put(listsMsg, `"${name}" was removed from this computer.`);
        if (query === list.id) history.replaceState(null, '', '/options.html');
        refresh().then(() => addBtn.focus());
      })));
      if (adding?.made === list.id) adding.el.replaceWith(card.el); else $('lists').insertBefore(card.el, adding?.el ?? null);
    }
    card.draw(page, refresh);
  }
  for (const [id, card] of keys) if (!page.keys.some((k) => k.id === id)) { card.el.remove(); keys.delete(id); }
  for (const key of page.keys) {
    let card = keys.get(key.id);
    if (!card) {
      keys.set(key.id, (card = keyCard(key, (text) => { put(keysMsg, text); refresh().then(() => addKeyBtn.focus()); },
        (changed) => { for (const l of changed) send({ type: 'sync', list: l.id }).catch(() => {}); })));
      $('keys').append(card.el);
    }
    card.draw(key, page.lists.filter((l) => l.key === key.id && l.ds).map((l) => ({ list: l.list, database: l.database ?? '' })));
  }
  $('keys').hidden = !page.keys.length;
  $('no-key').hidden = !!page.keys.length;
  const several = page.lists.length > 1, back = page.lists.find((l) => l.list.id === from) ?? page.lists[0]!;
  $('key-decides').hidden = !several || !page.keys.length;
  wear(back.list);
  $<HTMLAnchorElement>('to-list').href = '/list.html' + (several ? listQuery(back.list.id) : '');
}
const names = new Map<ListId, string>();

let turn = 0, latest: Promise<void> = Promise.resolve();
/** Reads lists, keys and connections again. Ends when the newest answer is drawn. */
function refresh(): Promise<void> {
  const mine = ++turn;
  return (latest = (async () => {
    const [now, stop] = [await overview(), await getStop(MAIN)];
    if (mine !== turn) return latest;
    page = { ...now, stop, info: page.info };
    if (!adding?.saving) draw();
  })());
}
browser.storage.onChanged.addListener((changes) => {
  if (Object.keys(changes).some((k) => [LISTS_KEY, KEYS, 'notion', 'notionStopped'].includes(k) || k.startsWith('notion:'))) refresh().catch((e) => put(listsMsg, explain(e)));
});

// ---- A new list: its card stands where the list will be

interface Adding { el: HTMLElement; saving?: boolean; made?: ListId }
let adding: Adding | undefined;
function openAdd() {
  if (adding) return adding.el.querySelector('input')!.focus();
  put(listsMsg, '');
  const used = (c: ListColor) => page.lists.filter((l) => l.list.color === c).length;
  let color = (Object.keys(LIST_COLORS) as ListColor[]).reduce((a, b) => (used(b) < used(a) ? b : a));
  const row = el('div', { class: 'list-row open new' }, el('i'), el('span', {}, el('b', {}, 'New list'), ' ', el('small', {}, 'Only on this computer')));
  const paint = () => { row.style.setProperty('--c', LIST_COLORS[color]); };
  const input = el('input', { id: 'new-list', class: 'field', autocomplete: 'off', maxlength: '60', 'aria-describedby': 'new-said new-help', 'data-testid': 'new-list' });
  const said = el('span', { id: 'new-said', class: 'wrong', role: 'status', 'data-testid': 'new-said' }), save = button('primary', 'save-new-list', 'Add', undefined, 'submit');
  const colors = colorField('new', (c) => { color = c; paint(); });
  colors.draw(color);
  paint();
  const form = el('form', { class: 'part' }, el('div', { class: 'named' }, el('label', { for: input.id }, 'Name'), said), input, colors.el,
    el('p', { id: 'new-help', class: 'help' }, 'Its items, tags and projects are kept apart from your other lists. You can share it with Notion after you add it.'),
    el('div', { class: 'line' }, save, button('ghost', 'add-cancel', 'Cancel', () => close())));
  const mine: Adding = (adding = { el: el('li', { class: 'card', 'data-testid': 'new-card' }, row, el('div', { class: 'body' }, form)) });
  const wrong = (text: string) => { put(said, text); input.setAttribute('aria-invalid', String(!!text)); };
  function close() {
    if (mine.saving) return;
    mine.el.remove();
    adding = undefined;
    addBtn.hidden = false;
    addBtn.focus();
  }
  input.addEventListener('input', () => wrong(''));
  form.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (mine.saving) return;
    mine.saving = save.disabled = true;
    try {
      const l: List = await addList(input.value, color);
      mine.made = l.id;
      mine.saving = false;
      await refresh();
      adding = undefined;
      addBtn.hidden = false;
      const card = lists.get(l.id)!;
      card.open();
      card.tell('Added. You can use it now. Sharing is optional.');
      card.focus();
    } catch (e) {
      mine.saving = save.disabled = false;
      wrong(explain(e));
      input.focus();
    }
  });
  addBtn.hidden = true;
  $('lists').append(mine.el);
  input.focus();
}
addBtn.addEventListener('click', openAdd);

// ---- A new key that no list uses yet

const form = keyForm('new', async (key, there) => {
  await refresh();
  put(keysMsg, there ? `This key is already here, under the name "${key.name}".` : `The key "${key.name}" was added. Choose it in the settings of a list.`);
  keys.get(key.id)?.focus();
}, () => { addKeyBtn.hidden = false; addKeyBtn.focus(); });
$('key-form').append(form.el);
addKeyBtn.addEventListener('click', () => { put(keysMsg, ''); addKeyBtn.hidden = true; form.open(); });

// ---- Start

mountName(from, $<HTMLFormElement>('name-form'), $('name-msg'), undefined, undefined, true);
mountShops($<HTMLTableSectionElement>('shops'), $<HTMLButtonElement>('update-shops'), $('shops-status'));
mountNewestCheck($<HTMLButtonElement>('check-newest'), $('newest-status'));
mountUpdate();
$('version').textContent = browser.runtime.getManifest().version;
await refresh().catch((e) => put(listsMsg, explain(e)));
followInfo((info) => { page.info = info; if (!adding?.saving) draw(); });
if (location.hash === '#add-list') {
  openAdd();
  history.replaceState(null, '', location.pathname + location.search); // not once more after a reload
} else if (query) {
  const card = lists.get(query as ListId);
  if (card) {
    card.open();
    card.el.scrollIntoView({ block: 'nearest' });
  } else if (page.lists.length) put(listsMsg, 'That list is no longer on this computer.');
}
learnWorkspaces().catch(() => {});
