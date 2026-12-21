import { PROPERTIES, typeOf } from './rows';

/** Pinned API version: databases are containers, rows live in a data source. */
export const NOTION_VERSION = '2025-09-03';
const API = 'https://api.notion.com/v1';
const CONFIG_KEY = 'notion';
const MIN_GAP_MS = 340; // about 3 requests per second
const MAX_TRIES = 5;

export interface NotionConfig {
  token: string;
  dataSourceId?: string;
  databaseName?: string;
}

export class NotionError extends Error {
  /** made: the id of the page that was created although the answer is an error. */
  constructor(public status: number, public code: string, message: string, public made?: string) { super(`Notion ${status} ${code}: ${message}`); }
  /** Offline, bad token or rate limit: the next item would fail the same way. */
  get stop() { return [0, 401, 429].includes(this.status); }
}

/** What went wrong and what to do about it, for people who do not know the API. */
export function explain(e: unknown): string {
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
let nextSlot = 0;
async function slot() {
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + MIN_GAP_MS;
  if (at > now) await sleep(at - now);
}

/** retryServerErrors=false for page creation: a 5xx may have created the page, so the caller must look first. */
export async function notionFetch(token: string, method: string, path: string, body?: unknown, retryServerErrors = true): Promise<any> {
  for (let attempt = 1; ; attempt++) {
    await slot();
    let res: Response;
    try {
      res = await fetch(API + path, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Notion-Version': NOTION_VERSION, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (res.ok) return await res.json(); // an answer that breaks off is a network error too
    } catch (e) {
      if (!retryServerErrors || attempt >= MAX_TRIES) throw new NotionError(0, 'network', String(e));
      await sleep(500 * 2 ** (attempt - 1));
      continue;
    }
    const err = await res.json().catch(() => ({}));
    const retry = [409, 429, 529].includes(res.status) || (res.status >= 500 && retryServerErrors);
    if (!retry || attempt >= MAX_TRIES) throw new NotionError(res.status, err.code ?? 'error', err.message ?? res.statusText, err.additional_data?.committed_resource_id);
    const after = Number(res.headers.get('Retry-After'));
    await sleep(after > 0 ? after * 1000 : 500 * 2 ** (attempt - 1));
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

/** Pages or databases (data sources) shared with the integration. */
export async function searchTargets(token: string, kind: 'page' | 'data_source'): Promise<Target[]> {
  const out: Target[] = [];
  let cursor: string | undefined;
  do {
    const r = await notionFetch(token, 'POST', '/search', { filter: { property: 'object', value: kind }, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) });
    out.push(...r.results.map((o: any) => ({ id: o.id, title: titleOf(o) })));
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor && out.length < 500);
  return out;
}

export async function createDatabase(token: string, pageId: string, name = 'OpenCart'): Promise<Required<Omit<NotionConfig, 'token'>>> {
  const d = await notionFetch(token, 'POST', '/databases', {
    parent: { type: 'page_id', page_id: pageId },
    title: [{ type: 'text', text: { content: name } }],
    initial_data_source: { properties: { Name: { title: {} }, ...PROPERTIES } },
  }, false);
  const ds = d.data_sources?.[0]?.id;
  if (!ds) throw new Error('Notion created the database but returned no data source id');
  return { dataSourceId: ds, databaseName: name };
}

/** Use an existing database: adds the missing columns, refuses columns with the right name but another type. */
export async function adoptDatabase(token: string, t: Target): Promise<Required<Omit<NotionConfig, 'token'>>> {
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
