import { PROPERTIES, typeOf } from './rows';

/** Pinned API version: databases are containers, rows live in a data source. */
export const NOTION_VERSION = '2025-09-03';
const API = 'https://api.notion.com/v1';
const CONFIG_KEY = 'notion';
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
  if (e.status === 401) return 'Notion does not accept the key. Open Settings and paste a valid one. Your changes are kept.';
  if (e.status === 403) return 'The key may not do this. In the Notion developer portal, allow it to read, update and insert content. On a free Notion plan the workspace can also be full.';
  if (e.code === 'in_trash') return 'The Notion database is in the trash. Restore it in Notion, or choose another one in Settings. Nothing was removed here.';
  if (e.status === 404) return 'The database is not shared with this key, or it was deleted. In Notion, open the database, then ••• > Connections, and add the connection. Nothing was removed here.';
  if (e.status === 429 || e.status >= 500) return 'Notion is busy or has a problem. OpenCart tries again by itself.';
  return `Notion refused this: ${e.message.replace(/^Notion \d+ \S+ /, '')}`;
}

export const getConfig = async (): Promise<NotionConfig | null> => ((await browser.storage.local.get(CONFIG_KEY))[CONFIG_KEY] as NotionConfig | undefined) ?? null;
export const setConfig = (c: NotionConfig) => browser.storage.local.set({ [CONFIG_KEY]: c });
export const clearConfig = () => browser.storage.local.remove(CONFIG_KEY);

// ---- HTTP: spacing + retry

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Before trying again. */
export const pause = (e: NotionError, attempt: number) => sleep(e.after > 0 ? e.after : 500 * 2 ** (attempt - 1));
let nextSlot = 0;
async function slot() {
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + MIN_GAP_MS;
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
    await slot();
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

export const testToken = async (token: string): Promise<string> => {
  const me = await notionFetch(token, 'GET', '/users/me');
  return me.bot?.workspace_name ?? me.name ?? 'connected';
};

export interface Target { id: string; title: string }
const titleOf = (o: any): string => {
  const t = o.title ?? (Object.values(o.properties ?? {}) as any[]).find((p) => p?.type === 'title')?.title;
  return (Array.isArray(t) ? t.map((x: any) => x.plain_text ?? '').join('') : '') || '(untitled)';
};

/** Pages or databases (data sources) shared with the integration. Each row of a database is a page too: no place for a new database, and it does not count for the limit.
 *  stop: the answer is no longer wanted. */
export async function searchTargets(token: string, kind: 'page' | 'data_source', stop = () => false): Promise<Target[]> {
  const out: Target[] = [];
  let cursor: string | undefined;
  do {
    const r = await notionFetch(token, 'POST', '/search', { filter: { property: 'object', value: kind }, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) });
    const real = r.results.filter((o: any) => kind !== 'page' || !['database_id', 'data_source_id'].includes(o.parent?.type));
    out.push(...real.map((o: any) => ({ id: o.id, title: titleOf(o) })));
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
    throw new Error('Notion did not confirm the new database, but may have made it. Wait a minute, press Connect again, and choose it from the existing databases. Create another one only if it is not there.');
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
  return { dataSourceId: t.id, databaseName: t.title };
}
