import { getLists, known, listKey, locked, MAIN, type List, type ListId } from '../lib/lists';
import { PROPERTIES, typeOf } from './rows';

/** Pinned API version: databases are containers, rows live in a data source. */
export const NOTION_VERSION = '2025-09-03';
const API = 'https://api.notion.com/v1';
const MIN_GAP_MS = 340; // about 3 requests per second
const MAX_TRIES = 5;
// After sleep or a network change an answer can never come, and fetch() alone waits for minutes.
const READ_MS = 30_000;
const LONG_MS = 60_000; // a page of rows on a slow line; and a change, which Notion may still save after we gave up on it

export interface NotionConfig {
  token: string;
  dataSourceId?: string;
  databaseName?: string;
  /** Entered on the welcome page, and no list chosen yet: going on without one there takes the key away. */
  draft?: boolean;
}

export class NotionError extends Error {
  /** made: the id of the page that was created although the answer is an error. after: how long Notion asks to wait, in ms. */
  constructor(public status: number, public code: string, message: string, public made?: string, public after = 0) { super(`Notion ${status} ${code}: ${message}`); }
  /** Offline, bad token or rate limit: the next item would fail the same way. */
  get stop() { return [0, 401, 429].includes(this.status); }
  /** Refused for now: nothing was saved. */
  get busy() { return [409, 429, 529].includes(this.status); }
  /** Nobody knows whether the change was saved. */
  get unsure() { return this.status === 0 || (this.status >= 500 && !this.busy); }
}

/** What went wrong and what to do about it, for people who do not know the API. */
export function explain(e: unknown): string {
  if (/quota/i.test(String(e))) return 'This browser has no space left to store the sync. Free some disk space, then press Refresh. Your changes are kept and sent later.';
  if (!(e instanceof NotionError)) return String((e as Error)?.message ?? e);
  if (e.status === 0) return 'Notion cannot be reached. Check the internet connection. Your changes are kept and sent later.';
  if (e.status === 401) return 'Notion does not accept the key. Replace it in Settings, under Notion keys. Your changes are kept.';
  if (e.status === 403) return 'The key may not do this. In the Notion developer portal, allow it to read, update and insert content. On a free Notion plan the workspace can also be full.';
  if (e.code === 'in_trash') return 'The Notion database is in the trash. Restore it in Notion, or choose another one in Settings. Nothing was removed here.';
  if (e.status === 404) return 'The database is not shared with this key, or it was deleted. In Notion, open the database, then ••• > Connections, and add the connection. Nothing was removed here.';
  if (e.status === 429 || e.status >= 500) return 'Notion is busy or has a problem. OpenCart tries again by itself.';
  return `Notion refused this: ${e.message.replace(/^Notion \d+ \S+ /, '')}`;
}

/** browser.storage.local key: the connection of one list, with its Notion key. */
export const configKey = (list: ListId) => listKey('notion', list);
export const getConfig = async (list: ListId): Promise<NotionConfig | null> => ((await browser.storage.local.get(configKey(list)))[configKey(list)] as NotionConfig | undefined) ?? null;
/** Not for a list that is gone, or its key would be here again. */
export const setConfig = (list: ListId, c: NotionConfig): Promise<void> => locked('connect', async () => browser.storage.local.set({ [configKey(await known(list))]: c }));

// ---- One Notion database belongs to one list

/** The database a list was connected to last. It stays after Disconnect, so that coming back to it is no reason to ask. */
export interface Last { ds: string; name?: string; at: number; /** Another list has it since. */ taken?: boolean }
export const lastKey = (list: ListId) => listKey('notionLast', list);
/** The first list was found connected to the database of another list. Only 1.6.1 can do that: it knows no other lists. */
export interface Stop { ds: string; list: ListId; name: string }
const STOPPED = 'notionStopped';

async function connections() {
  const lists = await getLists();
  const got = await browser.storage.local.get([STOPPED, ...lists.flatMap((l) => [configKey(l.id), lastKey(l.id)])]);
  return {
    stop: (got[STOPPED] ?? undefined) as Stop | undefined,
    all: lists.map((l) => ({ ...l, config: got[configKey(l.id)] as NotionConfig | undefined, last: (got[lastKey(l.id)] ?? undefined) as Last | undefined })),
  };
}
/** What has to be stored: which database each list uses, and a clash. The first list then loses its connection but not its key, so that nothing
 *  starts it again, not even 1.6.1 or the other list leaving that database. Only a person who chooses a database for it does. */
function unsettled({ all, stop }: Awaited<ReturnType<typeof connections>>): Record<string, unknown> {
  const [first, ...others] = all as [(typeof all)[0], ...typeof all], ds = first.config?.dataSourceId;
  const owner = ds && (first.last?.ds !== ds || first.last.taken) ? others.find((l) => l.config?.dataSourceId === ds || (l.last?.ds === ds && !l.last.taken)) : undefined;
  return {
    ...(owner && { [configKey(MAIN)]: { token: first.config!.token }, [STOPPED]: { ds, list: owner.id, name: owner.name } as Stop }),
    ...(ds && !owner && stop && { [STOPPED]: null }), // 1.6.1 connected it to one that is free
    ...Object.fromEntries(all.filter((l) => l.config?.dataSourceId && (l.config.dataSourceId !== l.last?.ds || l.last.taken) && !(owner && l === first))
      .map((l) => [lastKey(l.id), { ds: l.config!.dataSourceId!, name: l.config!.databaseName, at: Date.now() } satisfies Last])),
  };
}
/** Before a connection is used, shown or changed. */
export async function settleClash(): Promise<void> {
  if (Object.keys(unsettled(await connections())).length) await locked('connect', settleInLock);
}
/** The same for who holds locked('connect') already. */
export async function settleInLock(): Promise<void> {
  const change = unsettled(await connections());
  if (Object.keys(change).length) await browser.storage.local.set(change);
}
/** Set until a database is chosen for this list. */
export async function getStop(list: ListId): Promise<Stop | undefined> {
  if (list !== MAIN) return;
  await settleClash();
  const { all, stop } = await connections();
  return stop && { ...stop, name: all.find((l) => l.id === stop.list)?.name ?? stop.name };
}
/** Another list that is connected to it. */
export async function otherUser(list: ListId, ds: string): Promise<List | undefined> {
  await settleClash();
  return (await connections()).all.find((l) => l.id !== list && l.config?.dataSourceId === ds);
}
/** Another list that was the last to use it. Not the one that is connected to it now: see otherUser. */
export const leftBy = async (list: ListId, ds: string): Promise<List | undefined> => (await connections()).all.find((l) => l.id !== list && l.last?.ds === ds && !l.last.taken);
/** The name of the database the list belongs to, also after Disconnect. */
export async function databaseOf(list: ListId): Promise<string | undefined> {
  const l = (await connections()).all.find((x) => x.id === list);
  return (l?.config?.dataSourceId && l.config.databaseName) || l?.last?.name;
}
/** A person chose this database for the list. Inside locked('connect'). */
export async function setDatabase(list: ListId, c: NotionConfig & { dataSourceId: string }): Promise<void> {
  await known(list);
  const { all } = await connections();
  await browser.storage.local.set({
    // Whoever had it before no longer comes back to it without a question.
    ...Object.fromEntries(all.filter((l) => l.last?.ds === c.dataSourceId).map((l) => [lastKey(l.id), { ...l.last!, taken: true }])),
    [configKey(list)]: c,
    [lastKey(list)]: { ds: c.dataSourceId, name: c.databaseName, at: Date.now() } satisfies Last,
    ...(list === MAIN && { [STOPPED]: null }),
  });
}

/** The name the database has in Notion now, read with a sync. The list may have been connected elsewhere, or removed, meanwhile. */
export async function noteDatabaseName(list: ListId, ds: string, name: string): Promise<void> {
  const is = (c: NotionConfig | null) => c?.dataSourceId === ds && c.databaseName !== name;
  if (!name || !is(await getConfig(list))) return;
  await locked('connect', async () => {
    const got = await browser.storage.local.get([configKey(list), lastKey(list)]), c = (got[configKey(list)] ?? null) as NotionConfig | null, last = got[lastKey(list)] as Last | undefined;
    if (!is(c) || !(await getLists()).some((l) => l.id === list)) return;
    await browser.storage.local.set({ [configKey(list)]: { ...c, databaseName: name }, ...(last?.ds === ds && { [lastKey(list)]: { ...last, name } }) });
  });
}

// ---- HTTP: spacing + retry

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Before trying again. */
export const pause = (e: NotionError, attempt: number) => sleep(e.after > 0 ? e.after : 500 * 2 ** (attempt - 1));
/** Per key, as Notion counts: lists with one key share it, others do not wait for each other. */
const nextSlot = new Map<string, number>();
async function slot(token: string) {
  const now = Date.now();
  const at = Math.max(now, nextSlot.get(token) ?? 0);
  nextSlot.set(token, at + MIN_GAP_MS);
  if (at > now) await sleep(at - now);
}

/**
 * Reads are repeated. A write whose outcome is unknown is never repeated here: it may have been saved, and someone else may have
 * changed the same thing since. The caller must look first. A change to a page is not even repeated after a refusal, because the wait can be long.
 */
export async function notionFetch(token: string, method: string, path: string, body?: unknown): Promise<any> {
  const read = method === 'GET' || path === '/search' || /\/query(\?|$)/.test(path);
  const once = method === 'PATCH' && path.startsWith('/pages/');
  for (let attempt = 1; ; attempt++) {
    await slot(token);
    let res: Response;
    try {
      res = await fetch(API + path, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Notion-Version': NOTION_VERSION, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(method === 'GET' || path === '/search' ? READ_MS : LONG_MS),
        cache: 'no-store', // else the next request for the same address waits 20 s behind one that got no answer
      });
      if (res.ok) return await res.json(); // an answer that breaks off is a network error too
    } catch (e) {
      if (!read || attempt >= MAX_TRIES) throw new NotionError(0, 'network', String(e));
      await sleep(500 * 2 ** (attempt - 1));
      continue;
    }
    const err = await res.json().catch(() => ({}));
    const e = new NotionError(res.status, err.code ?? 'error', err.message ?? res.statusText, err.additional_data?.committed_resource_id, Number(res.headers.get('Retry-After')) * 1000 || 0);
    if (once || !(e.busy || (e.unsure && read)) || attempt >= MAX_TRIES) throw e;
    await pause(e, attempt);
  }
}

// ---- Setup calls used by the options page

/** What Notion says about a key: its workspace, and the name its connection has there ('': none given). */
export interface About { workspace: string; name: string }
export const testToken = async (token: string): Promise<About> => {
  const me = await notionFetch(token, 'GET', '/users/me'), name = typeof me.name === 'string' ? me.name : '';
  return { workspace: me.bot?.workspace_name ?? (name || 'connected'), name };
};

export interface Target { id: string; title: string }
/** '': it has none. */
export const nameOf = (o: any): string => {
  const t = o.title ?? (Object.values(o.properties ?? {}) as any[]).find((p) => p?.type === 'title')?.title;
  return Array.isArray(t) ? t.map((x: any) => x.plain_text ?? '').join('') : '';
};

/** Pages or databases (data sources) shared with the integration. Each row of a database is a page too: no place for a new database, and it does not count for the limit.
 *  stop: the answer is no longer wanted. */
export async function searchTargets(token: string, kind: 'page' | 'data_source', stop = () => false): Promise<Target[]> {
  const out: Target[] = [];
  let cursor: string | undefined;
  do {
    const r = await notionFetch(token, 'POST', '/search', { filter: { property: 'object', value: kind }, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) });
    const real = r.results.filter((o: any) => kind !== 'page' || !['database_id', 'data_source_id'].includes(o.parent?.type));
    out.push(...real.map((o: any) => ({ id: o.id, title: nameOf(o) || '(untitled)' })));
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor && out.length < 500 && !stop());
  return out;
}

export async function createDatabase(token: string, pageId: string, name = 'OpenCart'): Promise<Required<Omit<NotionConfig, 'token' | 'draft'>>> {
  const d = await notionFetch(token, 'POST', '/databases', {
    parent: { type: 'page_id', page_id: pageId },
    title: [{ type: 'text', text: { content: name } }],
    initial_data_source: { properties: { Name: { title: {} }, ...PROPERTIES } },
  }).catch((e) => {
    if (!(e instanceof NotionError && e.unsure)) throw e;
    throw new Error('Notion did not confirm the new database, but may have made it. Wait a minute, click Look again, and choose it in the menu. Create another one only if it is not there.');
  });
  const ds = d.data_sources?.[0]?.id;
  if (!ds) throw new Error('Notion created the database but returned no data source id');
  return { dataSourceId: ds, databaseName: name };
}

/** Use an existing database: adds the missing columns, refuses columns with the right name but another type. */
export async function adoptDatabase(token: string, t: Target): Promise<Required<Omit<NotionConfig, 'token' | 'draft'>>> {
  const ds = await notionFetch(token, 'GET', `/data_sources/${t.id}`);
  const have = ds.properties as Record<string, { type: string }>;
  const missing: Record<string, unknown> = {};
  const clash: string[] = [];
  for (const [name, def] of Object.entries(PROPERTIES)) {
    const type = typeOf(def);
    if (!have[name]) missing[name] = def;
    else if (have[name]!.type !== type) clash.push(`"${name}" is ${have[name]!.type}, needs ${type}`);
  }
  if (clash.length) throw new Error(`This database has columns of another type: ${clash.join('; ')}. Rename them or create a new database.`);
  if (Object.keys(missing).length) await notionFetch(token, 'PATCH', `/data_sources/${t.id}`, { properties: missing });
  return { dataSourceId: t.id, databaseName: nameOf(ds) || t.title }; // the menu can be older than a new name
}
