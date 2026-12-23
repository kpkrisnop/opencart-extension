import { setNotionColors } from '../lib/choices';
import { send } from '../lib/messages';
import { adoptDatabase, clearConfig, explain, getConfig, searchTargets, setConfig, testToken, type Target } from '../sinks/notion';
import { startOver, type SyncReport } from '../sinks/sync';

type Kind = 'data_source' | 'page';
/** null: there is no key. */
export type Found = 'looking' | 'failed' | Target[] | null;

interface Page {
  kinds: Kind[];
  /** What the key can see. */
  show(kind: Kind, found: Found): void;
  /** The connection in the storage has changed. elsewhere: maybe not by this page, so what is being typed here stays. */
  stored(elsewhere: boolean): Promise<unknown>;
  /** News that is not the answer to a button: a text or an error. */
  say(news: unknown): void;
  /** The welcome page: a key entered here is only a draft until a list is chosen. */
  draft?: boolean;
}

/** Run one action: button disabled meanwhile, errors shown in plain text (never the key). null: something else has already said more. */
export async function act(btn: HTMLButtonElement, msg: HTMLElement, busy: string, fn: () => Promise<string | null>) {
  btn.disabled = true;
  msg.textContent = busy;
  try { msg.textContent = (await fn()) ?? msg.textContent; } catch (e) { msg.textContent = explain(e); }
  btn.disabled = false;
}

/** Connecting to Notion, for Settings and the welcome page. The key goes to the extension storage and to Notion, nowhere else.
 *  Both can be open at once, and each follows what the other stores. */
export function connector(page: Page) {
  const { kinds, stored, say, draft } = page;
  // Counts up with each Connect and Disconnect: an answer for an older one is ignored.
  let now = 0;
  /** The stored key as this page knows it. */
  let key: string | undefined;
  /** Skipping, Disconnect and a change of key on the other page also stop a list that is being set up. Connect here does not. */
  let stops = 0;
  const stop = () => { now++; stops++; };
  const last: Partial<Record<Kind, Found>> = {};
  const show: Page['show'] = (kind, found) => { last[kind] = found; page.show(kind, found); };
  const none = () => { for (const k of kinds) show(k, null); };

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

  browser.storage.onChanged.addListener(async (changes) => {
    if (!('notion' in changes)) return;
    const token = (await getConfig())?.token; // the event can be older than what this page did since
    if (token !== key) {
      key = token;
      stop();
      say(token ? 'A key was entered on another page.' : 'Disconnected on another page.');
      if (token) look(token).catch(say);
      else none();
    }
    await stored(true);
  });

  return {
    stop,
    /** What the stored key can see. When the page opens: not if Connect was pressed before the storage answered. */
    async resume(again = false) {
      const c = await getConfig();
      key ??= c?.token;
      if (c?.token && (again || !now) && !(draft && c.dataSourceId)) await look(c.token).catch(say);
    },
    /** Nothing typed: the stored key again. Gives the name of the workspace, or null when Disconnect or another Connect came between. */
    async connect(typed: string): Promise<string | null> {
      const mine = ++now;
      try {
        const before = await getConfig();
        key ??= before?.token;
        const token = typed.trim() || before?.token;
        if (!token) throw new Error('Paste the key first.');
        const ws = await testToken(token);
        // Read again: Notion can take long, and a list may have been chosen or the key changed meanwhile, here or on another page.
        const c = await getConfig();
        if (mine !== now) return null;
        if (c?.token !== before?.token && c?.token !== token) throw new Error(c ? 'Another key was entered meanwhile. Press Connect again to use this one.' : 'Disconnected.');
        key = token;
        if (c?.token !== token) await setConfig({ token, ...(draft && { draft }) });
        else if (c.draft && !draft) await setConfig({ ...c, draft: undefined });
        await stored(false);
        return mine === now && (await look(token, mine)) ? ws : null;
      } catch (e) {
        if (mine !== now) return null;
        // This Connect cut a search off: the stored key is still there, so look again.
        if (key && kinds.some((k) => last[k] === undefined || last[k] === 'looking')) look(key).catch(() => {});
        throw e;
      }
    },
    /** False: stopped meanwhile, nothing is stored. */
    async use(t: Target, make: (token: string, t: Target) => ReturnType<typeof adoptDatabase> = adoptDatabase): Promise<boolean> {
      const mine = stops, c = await getConfig();
      if (!c) throw new Error('Not connected.');
      const target = await make(c.token, t);
      await startOver(target.dataSourceId);
      // Disconnect may have been pressed meanwhile: do not store the deleted key again. Or another list was chosen on another page.
      const at = await getConfig();
      if (mine !== stops) return false;
      if (at?.token === c.token && ![c.dataSourceId, target.dataSourceId].includes(at.dataSourceId)) throw new Error('Another list was chosen on another page meanwhile. Choose again if you want this one.');
      if (at?.token !== c.token) throw new Error('Disconnected before the setup finished. Connect again to use the database.');
      await setConfig({ token: c.token, ...target });
      await stored(true); // another key may be half typed
      return true;
    },
    async disconnect() {
      stop();
      key = undefined;
      await clearConfig();
      await setNotionColors(null);
      none();
      await stored(false);
    },
  };
}

/** Load the shared list, then send what Notion lacks. */
export async function syncAll(): Promise<SyncReport> {
  const r: SyncReport | { error: string } | null = await send({ type: 'sync', full: true });
  if (!r) throw new Error('Notion is not set up.');
  if (!('synced' in r)) throw new Error(r.error);
  return r;
}
