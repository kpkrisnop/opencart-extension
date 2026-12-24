import { setNotionColors } from '../lib/choices';
import { known, locked, type ListId } from '../lib/lists';
import { send } from '../lib/messages';
import { checkKey, dropDraft, enterKey, idOf, keepKey, leaveKey, tokenOf } from '../sinks/keys';
import { adoptDatabase, configKey, databaseOf, explain, getConfig, otherUser, searchTargets, setDatabase, settleClash, settleInLock, type Target } from '../sinks/notion';
import { fromElsewhere, lastWith, startOver, usedBy, type SyncReport } from '../sinks/sync';

type Kind = 'data_source' | 'page';
/** null: there is no key. */
export type Found = 'looking' | 'failed' | Target[] | null;

interface Page {
  /** The list that is connected here. */
  list: ListId;
  kinds: Kind[];
  /** Where the page says what goes on. A question comes before it. */
  msg: HTMLElement;
  /** What the key can see. */
  show(kind: Kind, found: Found): void;
  /** The connection in the storage has changed. elsewhere: maybe not by this page, so what is being typed here stays. */
  stored(elsewhere: boolean): Promise<unknown>;
  /** News that is not the answer to a button: a text or an error. */
  say(news: unknown): void;
  /** The welcome page: a key entered here is only a draft until a list is chosen. */
  draft?: boolean;
  /** Whether someone sees what the key opens. If not, a key from another page is no reason to ask Notion. */
  looks?: () => boolean;
  /** A question is open (true), or was answered or closed. */
  asks?(open: boolean): void;
}

/** Run one action: button disabled meanwhile, errors shown in plain text (never the key). null: something else has already said more. */
export async function act(btn: HTMLButtonElement, msg: HTMLElement, busy: string, fn: () => Promise<string | null>) {
  btn.disabled = true;
  msg.textContent = busy;
  try { msg.textContent = (await fn()) ?? msg.textContent; } catch (e) { msg.textContent = explain(e); }
  btn.disabled = false;
}

/** Another Notion database would get what is on this list. from: the one it belongs to now. left: the list that used the other one last. alone: it was never connected. Without an answer nothing happens, and the cursor stands on "Do not copy". */
function copyQuestion(msg: HTMLElement, count: number, to: string, from?: string, left?: string, alone = false) {
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...kids: (Node | string)[]) => {
    const e = Object.assign(document.createElement(tag), { className });
    e.append(...kids);
    return e;
  };
  const button = (text: string, testid: string, cls: string) => { const b = el('button', 'btn ' + cls, text); b.type = 'button'; b.dataset.testid = testid; return b; };
  const items = count === 1 ? '1 item' : `${count} items`;
  const no = button('Do not copy', 'copy-no', 'primary'), yes = button('Copy ' + items, 'copy-yes', 'secondary');
  // Names come from Notion: set as text.
  const box = el('div', 'note question',
    el('p', '', el('b', '', `Copy this list to ${to}?`)),
    el('p', '', (left ? `Your list "${left}" used ${to} last, so the two lists would be mixed.` : alone ? 'So far this list is only on this computer.' : `This list belongs to ${from ? `"${from}"` : 'another Notion database'}.`)
      + ` If you go on, ${items}${alone && !left ? '' : ` that ${count === 1 ? 'is' : 'are'} new or changed`} ${count === 1 ? 'is' : 'are'} copied to ${to}, with notes, tags and names. Everyone who can open that database then sees ${count === 1 ? 'it' : 'them'}.`),
    el('div', 'line', no, yes));
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', 'Copy this list?');
  box.dataset.testid = 'copy-question';
  const busy = msg.textContent;
  msg.textContent = '';
  msg.before(box);
  no.focus();
  let close!: (answer?: boolean) => void;
  const answer = new Promise<boolean | undefined>((done) => { close = (a) => { box.remove(); if (a) msg.textContent = busy; done(a); }; });
  no.onclick = () => close(false);
  yes.onclick = () => close(true);
  box.onkeydown = (e) => { if (e.key === 'Escape') close(false); };
  return { answer, close };
}

/** Connecting one list to Notion, for its card in Settings and for the welcome page. The key goes to the extension storage and to Notion, nowhere else.
 *  Both pages can be open at once, and each follows what the other stores. */
export function connector(page: Page) {
  const { list, kinds, msg, stored, say, draft, looks = () => true } = page;
  // Counts up with each new search or check, and with Disconnect: an answer for an older one is ignored.
  let now = 0;
  /** The key of the list as this page knows it. id: it stays the same when the key is replaced. */
  let key: string | undefined, id: string | undefined;
  /** Another key, chosen or entered here. The list gets it when a database is chosen for it: until then the old connection goes on. */
  let entered: string | undefined, enteredId: string | undefined;
  /** Skipping, Disconnect, another choice and a change of key on the other page also stop a list that is being set up. Connect here does not. */
  let stops = 0;
  /** Closes an open question without an answer: it was about a key or a choice that no longer counts. */
  let unask = () => {};
  const stop = () => { now++; stops++; unask(); };
  const last: Partial<Record<Kind, Found>> = {};
  const show: Page['show'] = (kind, found) => { last[kind] = found; page.show(kind, found); };
  const none = () => { for (const k of kinds) show(k, null); };
  const read = async () => { const c = await getConfig(list); return { c, id: await idOf(c?.token) }; };

  /** Databases first. The search for pages also goes through every saved product, and nobody has to wait for it. False: no longer wanted. */
  async function look(token: string, mine = ++now): Promise<boolean> {
    const old = () => mine !== now;
    // Also takes away what an older key could see.
    for (const k of kinds) show(k, 'looking');
    try {
      const dbs = await searchTargets(token, 'data_source', old);
      if (old()) return false;
      show('data_source', dbs);
    } catch (e) {
      if (old()) return false;
      for (const k of kinds) show(k, 'failed');
      throw e;
    }
    if (kinds.includes('page')) searchTargets(token, 'page', old).then((pages) => old() || show('page', pages), () => old() || show('page', 'failed'));
    return true;
  }

  /** The chosen key as it is now: it can have been replaced since. */
  const chosen = async () => (entered = (enteredId && (await tokenOf(enteredId))) || entered);
  const ready = read().then((r) => { if (!now && !key) { key = r.c?.token; id = r.id; } });

  browser.storage.onChanged.addListener(async (changes) => {
    if (!(configKey(list) in changes)) return;
    await ready;
    const { c, id: at } = await read(), token = c?.token; // the event can be older than what this page did since
    if (token !== key) {
      const replaced = !!at && at === id, removed = !token && !!id && !(await tokenOf(id));
      key = token;
      id = at;
      if (!replaced) {
        entered = enteredId = undefined;
        stop();
        say(token ? (c!.dataSourceId ? 'This list was connected on another page.' : 'A key was entered on another page.') : removed ? 'The key was removed. This list is now only on this computer.' : 'Disconnected on another page.');
        if (!token) none();
        else if (looks()) look(token).catch(say);
      }
    }
    await stored(true);
  });

  return {
    stop,
    /** A new key works, but the list still uses the old one. */
    unused: () => !!entered,
    /** What the key can see, the chosen one or else the stored one. When the page opens: not if Connect was pressed before the storage answered. */
    async resume(again = false) {
      const { c, id: at } = await read();
      if (!key) { key = c?.token; id = at; }
      const token = (await chosen()) ?? c?.token;
      if (token && (again || !now) && !(draft && c?.dataSourceId)) await look(token).catch(say);
    },
    /** Settings: one of the stored keys, for this list. undefined: the choice is taken back. */
    async pick(other: string | undefined): Promise<void> {
      stop();
      const mine = now, { c, id: at } = await read(), token = other === undefined ? undefined : await tokenOf(other);
      if (mine !== now) return;
      key = c?.token;
      id = at;
      entered = token === c?.token ? undefined : token;
      enteredId = entered && other;
      const use = entered ?? c?.token;
      if (use) await look(use).catch(say); else none();
    },
    /** Nothing typed: the stored key again. Gives the name of the workspace, or null when Disconnect or another Connect came between. */
    async connect(typed: string): Promise<string | null> {
      const mine = ++now;
      unask();
      try {
        const before = await getConfig(list);
        key ??= before?.token;
        const token = typed.trim() || entered || before?.token || '';
        const about = await checkKey(token);
        if (mine !== now) return null;
        // Read again: Notion can take long, and a list may have been chosen or the key changed meanwhile, here or on another page.
        const ok = await enterKey(list, token, about, (c) => {
          if (mine !== now) return false;
          if (c?.token !== before?.token && c?.token !== token) throw new Error(c ? 'Another key was entered meanwhile. Press Connect again to use this one.' : 'Disconnected.');
          entered = c?.dataSourceId && c.token !== token ? token : undefined;
          enteredId = undefined;
          if (!entered) key = token;
          return true;
        });
        if (!ok) return null;
        if (!entered) id = await idOf(token);
        await stored(false);
        return mine === now && (await look(token, mine)) ? about.workspace : null;
      } catch (e) {
        if (mine !== now) return null;
        // This Connect cut a search off: the stored key is still there, so look again.
        const works = entered ?? key;
        if (works && kinds.some((k) => last[k] === undefined || last[k] === 'looking')) look(works).catch(() => {});
        throw e;
      }
    },
    /** Before a list that belongs to another database is copied to this one, it asks. False: stopped meanwhile, nothing is stored. */
    async use(t: Target, make: (token: string, t: Target) => ReturnType<typeof adoptDatabase> = adoptDatabase): Promise<boolean> {
      unask();
      const mine = stops;
      await settleClash();
      const c = await getConfig(list), token = (await chosen()) ?? c?.token;
      if (!token) throw new Error('Not connected.');
      const own = make === adoptDatabase;
      let agreed = false;
      /** False: the question was closed without an answer. */
      const sure = async (ds?: string) => {
        const count = agreed ? 0 : await fromElsewhere(list, ds, !own);
        if (mine !== stops) return false;
        if (!count) return true;
        const from = await databaseOf(list), left = ds && (await usedBy(list, ds))?.name, alone = !(await lastWith(list)) && !c?.dataSourceId;
        if (mine !== stops) return false;
        const q = copyQuestion(msg, count, own ? `"${t.title}"` : `the new database in "${t.title}"`, from, left, alone);
        unask = q.close;
        page.asks?.(true);
        const answer = await q.answer;
        unask = () => {};
        page.asks?.(false);
        if (answer === false) throw new Error('Nothing was copied. Your list stays as it is.');
        return (agreed = !!answer);
      };
      const refuseTaken = async (ds: string) => {
        const other = await otherUser(list, ds);
        if (other) throw new Error(`"${t.title}" already belongs to your list "${other.name}". One Notion database holds one list. Choose another one.`);
      };
      // Before anything is changed in Notion.
      if (own) await refuseTaken(t.id);
      if (!(await sure(own ? t.id : undefined))) return false;
      const target = await make(token, t);
      // And again: items can have been saved, or the list connected elsewhere, meanwhile.
      if (!(await sure(target.dataSourceId))) return false;
      // Two pages must not give one database to two lists at the same time.
      const done = await locked('connect', async () => {
        await known(list);
        await settleInLock();
        await refuseTaken(target.dataSourceId);
        // Disconnect may have been pressed meanwhile, here or on another page: do not store the key again. Or another list was chosen there.
        const at = await getConfig(list);
        if (mine !== stops) return false;
        if (at?.dataSourceId && at.token === c?.token && ![c?.dataSourceId, target.dataSourceId].includes(at.dataSourceId)) throw new Error('Another list was chosen on another page meanwhile. Choose again if you want this one.');
        if (!(await keepKey(token))) throw new Error('The key was removed or replaced before the setup finished. Nothing was changed.');
        if (at?.token !== c?.token) throw new Error(at ? 'This list was connected on another page meanwhile. Nothing was changed.' : 'Disconnected before the setup finished. Connect again to use the database.');
        await startOver(list, target.dataSourceId);
        if (mine !== stops) return false;
        key = token;
        id = await idOf(token);
        entered = enteredId = undefined;
        await setDatabase(list, { token, ...target });
        return true;
      });
      if (done) await stored(true); // another key may be half typed
      return done && mine === stops; // else: Disconnect came at the last moment, and has the last word
    },
    /** The key stays, under Notion keys. */
    async disconnect() {
      stop();
      key = id = entered = enteredId = undefined;
      await settleClash(); // it remembers the database
      await leaveKey(list);
      await setNotionColors(list, null);
      none();
      await stored(false);
    },
    /** The first steps, going on without a shared list: a key that was only entered there goes. */
    async skip() {
      stop();
      const own = (await getConfig(list))?.draft;
      entered = enteredId = undefined;
      if (own) key = id = undefined;
      await dropDraft(list);
      if (!own) return;
      none();
      await stored(false);
    },
  };
}

/** Load the shared list, then send what Notion lacks. */
export async function syncAll(list: ListId): Promise<SyncReport> {
  const r: SyncReport | { error: string } | null = await send({ type: 'sync', list, full: true });
  if (!r) throw new Error('Notion is not set up.');
  if (!('synced' in r)) throw new Error(r.error);
  return r;
}
