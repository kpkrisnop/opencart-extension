import './lists.css';
import { liveQuery } from 'dexie';
import { dbOf } from '../lib/db';
import { currentList, getLists, LIST_COLORS, LISTS_KEY, type List, type ListId } from '../lib/lists';
import { getConfig, getStop } from '../sinks/notion';
import { getState, STATE, waiting, type SyncState } from '../sinks/sync';
import { icon } from './icons';
import { problems, when } from './sync';

type Kid = Node | string;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: Kid[]) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids);
  return e;
};

/** The list in the address of this page. Without one, or when that one is gone: the list used last. */
export async function listOfPage(): Promise<ListId> {
  const asked = new URLSearchParams(location.search).get('list');
  return (await getLists()).find((l) => l.id === asked)?.id ?? currentList();
}
export const listQuery = (id: ListId) => '?list=' + encodeURIComponent(id);
/** Behind the address of a list: its page To sort. With "/" and an id: one purchase there. */
export const TO_SORT = '#to-sort';
/** Everything on the page that is in the list's colour follows this. */
export const wear = (list: List) => document.documentElement.style.setProperty('--lc', LIST_COLORS[list.color]);

/** The lists now, and again after each change of a name, a colour or a connection (the first list can be named after its Notion database). */
export function followLists(show: (lists: List[]) => void) {
  const read = () => getLists().then(show, (e) => console.error('OpenCart: lists', e));
  browser.storage.onChanged.addListener((changes) => { if (LISTS_KEY in changes || 'notion' in changes) read(); });
  return read();
}

/** Instead of a page whose list was removed, here or in another window. page: where to go on. */
export function goneBox(name: string, first: List, page: string) {
  const box = el('main', { class: 'gone', 'data-testid': 'gone' }, el('h1', {}, `"${name}" is no longer on this computer`),
    el('p', { role: 'alert' }, 'It was removed in Settings, with its items. Nothing was deleted in Notion.'),
    el('a', { class: 'btn primary', href: page + listQuery(first.id), 'data-testid': 'gone-open' }, `Open ${first.name}`));
  return box;
}

export interface ListInfo { state: string; bad: boolean; /** Not known yet: null. */ buy: number | null; /** Connected to a Notion database. */ shared: boolean; /** That database lacks columns OpenCart needs. */ lacking?: boolean }

/** Where a list stands, in a few words. The whole reason is on its own page. */
export function stateOf(st: SyncState | null, left: number, stopped = false): Pick<ListInfo, 'state' | 'bad'> {
  const changes = left ? `${left} change${left === 1 ? '' : 's'} waiting` : '';
  if (stopped) return { state: 'Sync stopped', bad: true }; // it has no database any more
  if (!st) return { state: 'Only on this computer', bad: false };
  // With its time: a list that nobody looks at is not tried again as long as it has nothing to send.
  if (problems(st)) return { state: 'Problem with Notion' + (changes ? ', ' + changes : st.tried ? ' at ' + when(new Date(st.tried).toISOString()) : ''), bad: true };
  return { state: changes || (st.at ? 'Notion, synced ' + when(st.at) : 'Notion, not synced yet'), bad: false };
}

/** State and number to buy of every list, until it is stopped. */
export function followInfo(show: (info: Map<ListId, ListInfo>) => void): () => void {
  let turn = 0, sub: { unsubscribe(): void } | undefined;
  async function read() {
    const mine = ++turn;
    const all = await Promise.all((await getLists()).map(async ({ id }) => {
      const stopped = !!(await getStop(id)), c = await getConfig(id), ds = (c?.token && c.dataSourceId) || null;
      return { id, ds, st: ds ? await getState(ds) : null, stopped };
    }));
    if (mine !== turn) return;
    sub?.unsubscribe();
    // One database that cannot be read must not leave the others without an answer.
    sub = liveQuery(() => Promise.all(all.map(async ({ id, ds }) => {
      try { return [await dbOf(id).items.where('status').anyOf('want', 'in-cart').count(), ds ? (await waiting(id, ds)).length : 0] as const; } catch { return [null, 0] as const; }
    }))).subscribe({ next: (n) => show(new Map(all.map(({ id, ds, st, stopped }, i) => [id, { ...stateOf(st, n[i]![1], stopped), buy: n[i]![0], shared: !!ds, ...(st && (st.missing.length || st.error?.includes('Add missing columns')) && { lacking: true }) }]))), error: () => {} });
  }
  const again = () => { read().catch((e) => console.error('OpenCart: lists', e)); };
  const onChanged = (changes: Record<string, unknown>) => { if (Object.keys(changes).some((k) => k === LISTS_KEY || k === 'notion' || k.startsWith('notion:') || k.startsWith(STATE))) again(); };
  browser.storage.onChanged.addListener(onChanged);
  again();
  return () => { turn++; sub?.unsubscribe(); browser.storage.onChanged.removeListener(onChanged); };
}

/** One list in the menu and in Settings: its colour, name, state and how much is still to buy. */
export function listRow(row: HTMLElement) {
  const name = el('b'), state = el('small'), buy = el('em');
  row.classList.add('list-row');
  row.append(el('i'), el('span', {}, name, ' ', state), ' ', buy);
  return {
    el: row,
    draw(list: List, info?: ListInfo) {
      row.style.setProperty('--c', LIST_COLORS[list.color]);
      name.textContent = list.name;
      state.textContent = info?.state ?? '';
      state.classList.toggle('bad', !!info?.bad);
      buy.textContent = info && info.buy !== null ? `${info.buy} to buy` : '';
    },
  };
}

export interface MenuOpts {
  /** Said before the name, as in "Save to". */
  lead?: string;
  /** The name for a screen reader. It holds what is written on the button. */
  label: (name: string) => string;
  /** keep: the line below the lists is ticked. */
  pick(list: List, keep: boolean): void;
  /** A choice of another list to put something on, instead of the list to show: what is written on the button. */
  other?: string;
  /** Then also a tick below the lists, with this text. It starts without. */
  keep?: (name: string) => string;
  /** Where a list can be opened in a tab of its own. */
  href?: (id: ListId) => string;
  /** Links below the lists. */
  foot?: HTMLElement[];
}
/** The button in the colour of the list, and its menu. Hidden as long as set() has not given it more than one list. */
export function mountSwitcher(o: MenuOpts) {
  const name = el(o.other ? 'span' : 'b');
  const button = el('button', { type: 'button', class: o.other ? 'btn secondary' : 'list-btn', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'data-testid': o.other ? 'move' : 'list-switch' }, ...(o.lead ? [el('span', {}, o.lead)] : []), name, icon('chevron'));
  const rows = el('div', { role: 'group', 'aria-label': 'Lists' });
  const menu = el('div', { class: 'list-menu', role: 'menu', 'aria-label': o.other ? 'Move to' : 'Lists', 'data-testid': o.other ? 'move-menu' : 'list-menu' }, rows);
  const keep = o.keep && el('button', { type: 'button', class: 'list-keep', role: 'menuitemcheckbox', 'aria-checked': 'false', 'data-testid': 'move-keep' }), kept = () => keep?.getAttribute('aria-checked') === 'true';
  if (keep) {
    keep.tabIndex = -1;
    keep.addEventListener('click', () => keep.setAttribute('aria-checked', String(!kept())));
    menu.append(keep);
  }
  if (o.foot) {
    for (const f of o.foot) { f.setAttribute('role', 'menuitem'); f.tabIndex = -1; f.addEventListener('click', () => close()); }
    menu.append(el('div', { class: 'list-foot', role: 'none' }, ...o.foot));
  }
  menu.hidden = true;
  const box = el('div', { class: 'lists' }, button, menu);
  box.hidden = true;

  let lists: List[] = [], current: ListId | undefined, info = new Map<ListId, ListInfo>(), stop: (() => void) | undefined;
  const made = new Map<ListId, ReturnType<typeof listRow>>();
  /** Rows are changed in place, so that the one with the focus keeps it. */
  function draw() {
    for (const [id, r] of made) if (!lists.some((l) => l.id === id)) { r.el.remove(); made.delete(id); }
    lists.forEach((l, i) => {
      let r = made.get(l.id);
      if (!r) {
        const row: HTMLElement = o.href ? el('a', { href: o.href(l.id) }) : el('button', { type: 'button' });
        row.setAttribute('role', o.other ? 'menuitem' : 'menuitemradio');
        row.dataset.testid = o.other ? 'move-to' : 'list-option';
        row.dataset.list = l.id;
        row.tabIndex = -1;
        row.addEventListener('click', (e: MouseEvent) => {
          if (o.href && (e.ctrlKey || e.metaKey || e.shiftKey)) return close(); // Chrome opens it in another tab or window
          e.preventDefault();
          close(true);
          const now = lists.find((x) => x.id === l.id);
          if (now && now.id !== current) o.pick(now, kept());
        });
        made.set(l.id, (r = listRow(row)));
      }
      const about = info.get(l.id);
      if (!o.other) r.el.setAttribute('aria-checked', String(l.id === current));
      // Before the click: who gets to see it.
      r.draw(l, o.other && about ? { ...about, bad: false, state: about.shared ? 'Everyone who shares it in Notion will see this' : 'Only on this computer' } : about);
      if (rows.children[i] !== r.el) rows.insertBefore(r.el, rows.children[i] ?? null);
    });
  }
  const choices = () => [...menu.querySelectorAll<HTMLElement>('[role^=menuitem]')];
  function open() {
    keep?.setAttribute('aria-checked', 'false');
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    // Twelve lists are higher than a small window: the menu scrolls then. It opens upwards when it does not fit below (with a second line of text, which comes later), and stays inside the window.
    // In the popup it is as wide as the row of the button: Chrome makes the popup wider for whatever reaches past its edge, if only for a moment.
    const at = (menu.offsetParent ?? button).getBoundingClientRect(), below = innerHeight - at.bottom, up = at.top > below && menu.scrollHeight + 60 > below;
    menu.classList.toggle('up', up);
    menu.style.maxHeight = Math.max(150, (up ? at.top : below) - 8) + 'px';
    if (o.other) menu.style.left = Math.min(0, innerWidth - 8 - at.left - menu.offsetWidth) + 'px';
    stop ??= followInfo((i) => { info = i; draw(); });
    (choices().find((c) => c.getAttribute('aria-checked') === 'true') ?? choices()[0])?.focus();
  }
  function close(back = false) {
    if (menu.hidden) return;
    if (back) button.focus();
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    stop?.();
    stop = undefined;
  }
  // The second click of a double click would close it again.
  button.addEventListener('click', (e) => { if (e.detail < 2) menu.hidden ? open() : close(true); });
  button.addEventListener('keydown', (e) => { if (menu.hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); open(); } });
  box.addEventListener('focusout', (e) => { if (!box.contains(e.relatedTarget as Node | null)) close(); });
  menu.addEventListener('keydown', (e) => {
    const all = choices(), at = all.indexOf(document.activeElement as HTMLElement), go = (i: number) => { e.preventDefault(); all[(i + all.length) % all.length]?.focus(); };
    if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(-1);
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === 'Tab') close(true); // and on from the button
    else if (e.key === ' ') { e.preventDefault(); all[at]?.click(); }
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const starts = (c: HTMLElement) => (c.querySelector('b') ?? c).textContent!.trim().toLowerCase().startsWith(e.key.toLowerCase());
      const next = [...all.slice(at + 1), ...all.slice(0, at + 1)].find(starts);
      if (next) go(all.indexOf(next));
    }
  });
  return {
    el: box,
    set(all: List[], now: List) {
      [lists, current] = [o.other ? all.filter((l) => l.id !== now.id) : all, now.id];
      name.textContent = o.other ?? now.name;
      if (keep) keep.textContent = o.keep!(now.name);
      if (!o.other) button.title = now.name;
      button.setAttribute('aria-label', o.label(now.name));
      draw();
    },
    show(on: boolean) { if (!on) close(); box.hidden = !on; },
  };
}
