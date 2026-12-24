import { setNotionColors } from '../lib/choices';
import { getLists, locked, MAIN, type List, type ListId } from '../lib/lists';
import { configKey, explain, getConfig, NotionError, notionFetch, settleClash, settleInLock, testToken, type About, type NotionConfig } from './notion';

// The Notion keys of this computer, each with a name. A list uses the key whose token is in its connection (`notion`, `notion:<list>`). The token
// stays there too, so 1.6.1, 1.7.0 and a worker from before the update go on as they are. Whoever changes a key changes both in one write.

export interface NotionKey { id: string; name: string; /** '': not asked yet. */ workspace: string; token: string; /** Entered in the first steps and not used yet. */ draft?: boolean }
/** For the screen: never with the token. */
export type ShownKey = Omit<NotionKey, 'token' | 'draft'>;
/** browser.storage.local key. */
export const KEYS = 'notionKeys';
const NAME_MAX = 60;

const read = (stored: unknown): NotionKey[] => (Array.isArray(stored) ? stored : []).filter((k) => typeof k?.id === 'string' && k.id && typeof k.name === 'string' && typeof k.token === 'string' && k.token)
  .map(({ id, name, workspace, token, draft }) => ({ id, name, workspace: typeof workspace === 'string' ? workspace : '', token, ...(draft === true && { draft }) }));
async function state() {
  const lists = await getLists(), got = await browser.storage.local.get([KEYS, ...lists.map((l) => configKey(l.id))]);
  return { keys: read(got[KEYS]), lists: lists.map((l) => ({ ...l, config: (got[configKey(l.id)] ?? undefined) as NotionConfig | undefined })) };
}
type State = Awaited<ReturnType<typeof state>>;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const cleaned = (raw: string) => raw.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX).trim();
/** Home, Home 2, Home 3 … */
function free(raw: string, keys: NotionKey[]): string {
  const name = cleaned(raw) || 'Notion key';
  for (let n = 1; ; n++) {
    const end = n > 1 ? ' ' + n : '', next = name.slice(0, NAME_MAX - end.length) + end;
    if (!keys.some((k) => same(k.name, next))) return next;
  }
}
function checkName(raw: string, keys: NotionKey[], self?: string): string {
  const name = cleaned(raw);
  if (!name) throw new Error('Type a name for the key.');
  if (keys.some((k) => k.id !== self && same(k.name, name))) throw new Error(`There is already a key called "${name}".`);
  return name;
}
const made = (token: string, name: string, workspace: string): NotionKey => ({ id: crypto.randomUUID().slice(0, 8), name, workspace, token });

/** Every key that a list uses has its entry. Connections of 1.6.1 and 1.7.0 have none: their keys are named after the first list that uses them.
 *  Told apart by the token, so running twice or after an interruption adds nothing. */
function complete({ keys, lists }: State): NotionKey[] {
  const all = [...keys];
  for (const l of lists) if (l.config?.token && !all.some((k) => k.token === l.config!.token)) all.push({ ...made(l.config.token, free(l.name, all), ''), ...(l.config.draft && { draft: true }) });
  return all;
}
/** Inside locked('connect'). */
async function settled(): Promise<State> {
  const now = await state(), keys = complete(now);
  if (keys.length > now.keys.length) await browser.storage.local.set({ [KEYS]: keys });
  return { ...now, keys };
}
export async function settleKeys(): Promise<void> {
  const now = await state();
  if (complete(now).length > now.keys.length) await locked('connect', settled);
}

/** Only to ask Notion with it. */
export const tokenOf = async (id: string): Promise<string | undefined> => (await state()).keys.find((k) => k.id === id)?.token;
export const idOf = async (token: string | undefined): Promise<string | undefined> => (await state()).keys.find((k) => k.token === token)?.id;

export interface ListUse { list: List; /** The id of its key. */ key?: string; /** The Notion database it is connected to. */ ds?: string; database?: string }
/** All that Settings shows. */
export async function overview(): Promise<{ keys: ShownKey[]; lists: ListUse[] }> {
  await settleKeys();
  const { keys, lists } = await state();
  return {
    keys: keys.map(({ id, name, workspace }) => ({ id, name, workspace })),
    lists: lists.map(({ config: c, ...list }) => ({ list, key: c?.token && keys.find((k) => k.token === c.token)?.id, ...(c?.token && c.dataSourceId && { ds: c.dataSourceId, database: c.databaseName ?? '' }) })),
  };
}

/** Asks Notion whether it accepts a key that was just typed. Gives the names of its workspace and its connection. */
export async function checkKey(token: string): Promise<About> {
  const refused = () => new Error('Notion does not accept this key. Check that you copied all of it, then paste it again.');
  if (!token) throw new Error('Paste the key first.');
  if (/[^!-~]/.test(token)) throw refused(); // such a text cannot even be sent
  return testToken(token).catch((e) => { throw e instanceof NotionError && e.status === 401 ? refused() : e; });
}

/** What a key without a typed name is called: as its connection in Notion, else as its workspace. */
const given = ({ name, workspace }: About, keys: NotionKey[]) => free(cleaned(name) || workspace, keys);
/** A key that Notion has accepted. there: it was here already, and keeps its name. */
export const addKey = (token: string, typed: string, about: About): Promise<{ key: ShownKey; there: boolean }> => locked('connect', async () => {
  const { keys } = await settled(), old = keys.find((k) => k.token === token), { workspace } = about;
  const key = old ? { ...old, workspace, draft: undefined } : made(token, typed.trim() ? checkName(typed, keys) : given(about, keys), workspace);
  await browser.storage.local.set({ [KEYS]: old ? keys.map((k) => (k === old ? key : k)) : [...keys, key] });
  return { key: { id: key.id, name: key.name, workspace }, there: !!old };
});

export const renameKey = (id: string, typed: string): Promise<void> => locked('connect', async () => {
  const { keys } = await settled(), old = keys.find((k) => k.id === id);
  if (!old) throw new Error(KEY_GONE);
  const name = checkName(typed, keys, id);
  await browser.storage.local.set({ [KEYS]: keys.map((k) => (k === old ? { ...k, name, draft: undefined } : k)) });
});
export const KEY_GONE = 'This key is no longer on this computer.';

/** A key from before keys had names: ask Notion once for its workspace. */
export async function learnWorkspaces(): Promise<void> {
  for (const { id, workspace, token } of (await state()).keys) {
    if (workspace) continue;
    const name = await testToken(token).then((a) => a.workspace, () => '');
    if (name) await locked('connect', async () => {
      const { keys } = await settled();
      if (keys.some((k) => k.id === id && k.token === token)) await browser.storage.local.set({ [KEYS]: keys.map((k) => (k.id === id ? { ...k, workspace: name } : k)) });
    });
  }
}

/** Keys of the first steps that no list uses are left out: nobody was told that they stay. used: the tokens in the connections. */
const withoutUnused = (keys: NotionKey[], used: (string | undefined)[]) => keys.filter((k) => !k.draft || used.includes(k.token));

/** The key of the first steps, for a list that has no database yet. draft: it goes again when the person goes on without it, or enters another one.
 *  ok: looks at the connection as it is now, and can refuse. Everything in one write. */
export const enterKey = (list: ListId, token: string, about: About, ok: (c: NotionConfig | undefined) => boolean): Promise<boolean> => locked('connect', async () => {
  const { keys, lists } = await settled(), c = lists.find((l) => l.id === list)?.config;
  if (!ok(c)) return false;
  const takes = c?.token !== token && !c?.dataSourceId;
  const rest = withoutUnused(keys, [token, ...lists.map((l) => (l.id === list && takes ? token : l.config?.token))]), there = rest.some((k) => k.token === token);
  await browser.storage.local.set({
    ...((!there || rest.length < keys.length) && { [KEYS]: there ? rest : [...rest, { ...made(token, given(about, rest), about.workspace), draft: true }] }),
    ...(takes && { [configKey(list)]: { token, draft: true } satisfies NotionConfig }),
  });
  return true;
});

/** Entries of connections go together with a key: first emptied in the same write, so that never only one of the two is gone. */
async function drop(configs: string[], keys?: NotionKey[]) {
  await browser.storage.local.set({ ...(keys && { [KEYS]: keys }), ...Object.fromEntries(configs.map((k) => [k, null])) });
  await browser.storage.local.remove(configs);
}
/** Going on without the keys that were entered in the first steps. One that was here before, or is used by another list, stays under Notion keys. */
export const dropDraft = (list: ListId): Promise<void> => locked('connect', async () => {
  const { keys, lists } = await settled(), c = lists.find((l) => l.id === list)?.config;
  const rest = withoutUnused(keys, lists.map((l) => (l.id === list && c?.draft ? undefined : l.config?.token)));
  if (c?.draft) await drop([configKey(list)], rest);
  else if (rest.length < keys.length) await browser.storage.local.set({ [KEYS]: rest });
});
/** Settings: the list is no longer connected. Its key stays under Notion keys for good, also one from the first steps, because Settings says so. */
export const leaveKey = (list: ListId): Promise<void> => locked('connect', async () => {
  const { keys, lists } = await settled(), token = lists.find((l) => l.id === list)?.config?.token;
  await drop([configKey(list)], keys.some((k) => k.token === token && k.draft) ? keys.map((k) => (k.token === token ? { ...k, draft: undefined } : k)) : undefined);
});

const and = (names: string[]) => (names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1));
const shared = (s: State, token: string) => s.lists.filter((l) => l.config?.token === token && l.config.dataSourceId);

/** Another key in place of this one, for all lists that use it. First it must open the databases of all of them; else nothing changes. Gives those lists.
 *  wanted: false once the person took it back. Then nothing changes either. */
export async function replaceKey(id: string, typed: string, wanted = () => true): Promise<List[] | undefined> {
  const token = typed.trim(), before = await state(), old = before.keys.find((k) => k.id === id);
  if (!old) throw new Error(KEY_GONE);
  const taken = (keys: NotionKey[]) => {
    const other = keys.find((k) => k.token === token);
    if (other) throw new Error(other.id === id ? 'This is the key that is in use already.' : `This key is already here, under the name "${other.name}".`);
  };
  taken(before.keys);
  const { workspace } = await checkKey(token), opens = new Set<string>();
  for (;;) {
    const closed: string[] = [];
    for (const { config } of shared(await state(), old.token)) {
      const ds = config!.dataSourceId!;
      if (opens.has(ds)) continue;
      try { await notionFetch(token, 'GET', '/data_sources/' + ds); opens.add(ds); } catch (e) {
        if (!(e instanceof NotionError && [400, 403, 404].includes(e.status))) throw new Error(`Nothing was changed. ${e instanceof NotionError && e.status === 0 ? 'Notion cannot be reached. Check the internet connection.' : explain(e)}`);
        closed.push(`"${config!.databaseName}"`);
      }
    }
    if (closed.length) throw new Error(`The new key cannot open ${and(closed)}, so nothing was changed. In Notion, open the database, then ••• > Connections, and add the connection of the new key.`);
    // A list can have been connected with the old key meanwhile: then its database is looked at too.
    const lists = await locked('connect', async () => {
      if (!wanted()) return;
      const now = await settled(), using = shared(now, old.token);
      if (!now.keys.some((k) => k.id === id && k.token === old.token)) throw new Error('The key was changed on another page meanwhile. Nothing was changed here.');
      taken(now.keys);
      if (using.some((l) => !opens.has(l.config!.dataSourceId!))) return;
      await browser.storage.local.set({
        [KEYS]: now.keys.map((k) => (k.id === id ? { ...k, token, workspace, draft: undefined } : k)),
        ...Object.fromEntries(now.lists.filter((l) => l.config?.token === old.token).map((l) => [configKey(l.id), { ...l.config, token }])),
      });
      return using.map(({ config: _, ...l }) => l);
    });
    if (lists || !wanted()) return lists;
  }
}

/** Deletes the key everywhere. The lists that use it are disconnected and keep their items. told: the lists that were named in the question.
 *  False: another list uses it by now, and nothing was done. */
export async function removeKey(id: string, told: ListId[]): Promise<boolean> {
  await settleClash(); // it remembers the databases
  return locked('connect', async () => {
    await settleInLock();
    const now = await settled(), key = now.keys.find((k) => k.id === id);
    if (!key) return true;
    if (shared(now, key.token).some((l) => !told.includes(l.id))) return false;
    // Also of a list that was removed and is not cleaned up yet.
    const all = await browser.storage.local.get(null), base = configKey(MAIN);
    await drop(Object.keys(all).filter((k) => (k === base || k.startsWith(base + ':')) && (all[k] as NotionConfig | null)?.token === key.token), now.keys.filter((k) => k !== key));
    for (const l of now.lists) if (l.config?.token === key.token) await setNotionColors(l.id, null);
    return true;
  });
}
/** False: it is gone. For the end of a setup, inside locked('connect'): the key can have been removed or replaced meanwhile. */
export async function keepKey(token: string): Promise<boolean> {
  const { keys } = await settled(), key = keys.find((k) => k.token === token);
  if (key?.draft) await browser.storage.local.set({ [KEYS]: keys.map((k) => (k === key ? { ...k, draft: undefined } : k)) });
  return !!key;
}
/** The name of the key a list uses. */
export async function keyNameOf(list: ListId): Promise<string | undefined> {
  const token = (await getConfig(list))?.token;
  return (await state()).keys.find((k) => k.token === token)?.name;
}
