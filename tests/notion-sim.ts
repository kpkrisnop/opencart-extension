// A small Notion for tests: one workspace, kept in memory, with one key that opens everything and others that open only some databases. It follows the documentation where the sync depends on it:
// edit times rounded to the minute, paging, queries that never return trashed rows, options without regard to case that get
// a colour, unknown columns refused, 401/404/429/5xx. Used by the unit tests as fetch() and by the e2e tests behind a local server.

const EMPTY: Record<string, unknown> = { title: [], rich_text: [], number: null, select: null, multi_select: [], url: null, files: [], date: null };
const COLORS = ['blue', 'green', 'pink', 'orange', 'purple', 'red', 'yellow', 'brown', 'gray', 'default'];

interface Column { id: string; name: string; type: string; options: { id: string; name: string; color: string }[] }
interface Source { id: string; db: string; title: string; columns: Column[]; in_trash: boolean }
interface SimPage { id: string; ds: string; created: number; edited: number; in_trash: boolean; is_archived: boolean; cells: Record<string, any> }
interface Call { /** The key it came with. */ key: string; at: number; method: string; path: string; body: any }
interface Failure { method: string; path: RegExp; /** Only for this key. */ key?: string; status: number; headers?: Record<string, string>; message?: string; /** The server did the work, then failed to answer. */ after?: boolean; times?: number }

class Refused extends Error { constructor(public status: number, public code: string, message: string) { super(message); } }
const bad = (m: string) => new Refused(400, 'validation_error', m);
const minute = (t: number) => new Date(Math.floor(t / 60_000) * 60_000).toISOString();

export class NotionSim {
  token = 'test_token_1234';
  /** More keys, and the data sources each one opens. */
  keys = new Map<string, Set<string>>();
  /** The key of the request being answered. */
  private key = '';
  /** False: the database is no longer shared with the key. */
  shared = true;
  offline = false;
  sources = new Map<string, Source>();
  pages = new Map<string, SimPage>();
  databasesInTrash = new Set<string>();
  /** What the databases are in. Everything in a trashed page counts as trashed; whether a row says so is not documented, so the worst is assumed. */
  home = { parent: 'page_id' as 'page_id' | 'block_id' | 'workspace', shared: true, in_trash: false };
  /** Notion's own app shows dates to the minute; that the API keeps the seconds is not documented. */
  minuteDates = false;
  calls: Call[] = [];
  failures: Failure[] = [];
  /** Runs before a request is answered. */
  before?: (method: string, path: string, body: any, key: string) => unknown;
  /** Runs after a request was handled, before the client gets the answer. */
  after?: (method: string, path: string, body: any) => unknown;
  /** While set, queries answer from this copy: the index lags behind the pages. */
  index?: Map<string, SimPage>;
  pageSize = 100;
  private n = 0;
  constructor(public now: () => number = Date.now) {}
  private id(prefix: string) { return prefix + '-' + String(++this.n).padStart(4, '0'); }

  // ---- What a person does in Notion

  addSource(columns: Record<string, any>, title = 'OpenCart', id = this.id('ds')): Source {
    const s: Source = { id, db: 'db-' + id, title, columns: [], in_trash: false };
    this.sources.set(id, s);
    this.setColumns(s, columns);
    return s;
  }
  private setColumns(s: Source, columns: Record<string, any>) {
    for (const [name, def] of Object.entries(columns)) {
      const type = Object.keys(def).find((k) => k in EMPTY);
      if (!type) throw bad('unknown column type for ' + name);
      if (s.columns.some((c) => c.name === name)) continue;
      const c: Column = { id: this.id('col'), name, type, options: [] };
      for (const o of def[type].options ?? []) this.option(c, o.name);
      s.columns.push(c);
    }
  }
  renameColumn(s: Source, from: string, to: string) { s.columns.find((c) => c.name === from)!.name = to; }
  deleteColumn(s: Source, name: string) { s.columns = s.columns.filter((c) => c.name !== name); }
  rows(ds?: string) { return [...this.pages.values()].filter((p) => !p.in_trash && (!ds || p.ds === ds)); }
  /** The rows of one item, as the API shows them. */
  of(itemId: string) { return this.rows().map((p) => this.show(p)).filter((p) => plain(p.properties['Item ID']) === itemId); }
  /** Edit cells by hand: values as a person sees them. */
  edit(pageId: string, cells: Record<string, any>) { const p = this.pages.get(pageId)!; this.write(p, cells); p.edited = this.now(); }
  addRow(ds: string, cells: Record<string, any>, id = this.id('page')): SimPage {
    const p: SimPage = { id, ds, created: this.now(), edited: this.now(), in_trash: false, is_archived: false, cells: {} };
    this.write(p, cells);
    this.pages.set(id, p);
    return p;
  }
  /** Pages that are not rows. */
  notes = [{ id: 'home', title: 'Shopping' }];
  trash(pageId: string, in_trash = true) { this.pages.get(pageId)!.in_trash = in_trash; }

  // ---- Cells

  private option(c: Column, raw: string) {
    const name = String(raw).trim();
    if (name.includes(',')) throw bad('Option names cannot contain commas: ' + name);
    if (!name || name.length > 100) throw bad('Option name must be 1 to 100 characters');
    let o = c.options.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!o) c.options.push((o = { id: this.id('opt'), name, color: COLORS[c.options.length % COLORS.length]! }));
    return o;
  }
  private write(p: SimPage, cells: Record<string, any>) {
    const s = this.sources.get(p.ds)!, next: Record<string, any> = {};
    for (const [name, cell] of Object.entries(cells)) {
      const c = s.columns.find((x) => x.name === name || x.id === name);
      if (!c) throw bad(name + ' is not a property that exists.');
      if (!(c.type in cell)) throw bad(name + ' is expected to be ' + c.type + '.');
      const v = cell[c.type];
      const url = (u: unknown) => { if (typeof u !== 'string' || !u || u.length > 2000) throw bad('Invalid URL'); return u; };
      next[c.id] =
        c.type === 'title' || c.type === 'rich_text' ? (() => {
          if (v.length > 100) throw bad('at most 100 text objects');
          return v.map((t: any) => { if (t.text.content.length > 2000) throw bad('text.content.length should be ≤ 2000'); return { type: 'text', text: { content: t.text.content }, plain_text: t.text.content }; });
        })()
        : c.type === 'select' ? v && { ...this.option(c, v.name) }
        : c.type === 'multi_select' ? (() => { if (v.length > 100) throw bad('at most 100 options'); return [...new Set(v.map((o: any) => this.option(c, o.name)))].map((o: any) => ({ ...o })); })()
        : c.type === 'url' ? v && url(v)
        : c.type === 'files' ? v.map((f: any) => (f.type === 'file' ? f : { type: 'external', name: f.name, external: { url: url(f.external.url) } }))
        : c.type === 'date' ? v && { start: this.minuteDates ? minute(Date.parse(v.start)) : v.start, end: null, time_zone: null }
        : v;
    }
    Object.assign(p.cells, next);
  }
  private trashedAbove(s: Source) { return this.home.in_trash || this.databasesInTrash.has(s.db); }
  /** The page object of the API. */
  show(p: SimPage, only?: string[]): any {
    const s = this.sources.get(p.ds)!;
    return JSON.parse(JSON.stringify({
      object: 'page', id: p.id, created_time: minute(p.created), last_edited_time: minute(p.edited), in_trash: p.in_trash || this.trashedAbove(s), is_archived: p.is_archived,
      parent: { type: 'data_source_id', data_source_id: s.id, database_id: s.db },
      properties: Object.fromEntries(s.columns.filter((c) => !only || only.includes(c.name) || only.includes(c.id)).map((c) => [c.name, { id: c.id, type: c.type, [c.type]: p.cells[c.id] ?? EMPTY[c.type] }])),
    }));
  }
  private showSource(s: Source) {
    return { object: 'data_source', id: s.id, in_trash: s.in_trash, title: [{ plain_text: s.title }], parent: { type: 'database_id', database_id: s.db },
      properties: Object.fromEntries(s.columns.map((c) => [c.name, { id: c.id, name: c.name, type: c.type, [c.type]: c.type.endsWith('select') ? { options: c.options.map((o) => ({ ...o })) } : {} }])) };
  }

  // ---- The API

  private opens(ds: string) { return this.shared && (this.keys.get(this.key)?.has(ds) ?? true); }
  private source(id: string) {
    const s = this.sources.get(id);
    if (!s || !this.opens(id)) throw new Refused(404, 'object_not_found', 'Could not find data source with ID: ' + id + '. Make sure the relevant pages and databases are shared with your integration.');
    return s;
  }
  private page(id: string) {
    const p = this.pages.get(id);
    if (!p || !this.opens(p.ds)) throw new Refused(404, 'object_not_found', 'Could not find page with ID: ' + id);
    return p;
  }
  private query(s: Source, body: any, only?: string[]) {
    const f = body.filter;
    let test = (_: any) => true;
    if (f?.timestamp) { const from = Date.parse(f[f.timestamp].on_or_after); test = (p) => Date.parse(p[f.timestamp]) >= from; }
    else if (f) {
      if (!s.columns.some((c) => c.name === f.property)) throw bad('Could not find property with name or id: ' + f.property);
      test = (p) => plain(p.properties[f.property]).toLowerCase() === f.rich_text.equals.toLowerCase();
    }
    const all = [...(this.index ?? this.pages).values()].filter((p) => p.ds === s.id && !p.in_trash && !this.trashedAbove(s) && (body.archive_status === 'all' || !p.is_archived) && test(this.show(p)));
    const by = body.sorts?.[0]?.timestamp;
    if (by) all.sort((a, b) => (by === 'created_time' ? a.created - b.created : Math.floor(a.edited / 60_000) - Math.floor(b.edited / 60_000)));
    const r = this.list(all, body);
    return { ...r, results: r.results.map((p) => this.show(p, only)) };
  }
  private list<T>(all: T[], body: any) {
    const from = body.start_cursor ? Number(body.start_cursor) : 0, to = from + Math.min(body.page_size ?? 100, this.pageSize);
    return { object: 'list', results: all.slice(from, to), has_more: to < all.length, next_cursor: to < all.length ? String(to) : null };
  }
  private run(method: string, path: string, body: any): unknown {
    const [route, params] = path.split('?') as [string, string?];
    const [, kind, id, sub] = route.split('/');
    if (route === '/users/me') return { object: 'user', type: 'bot', name: 'Shop key', bot: { workspace_name: 'Test space' } };
    if (route === '/search') {
      // Every row of a database is a page too. The order is not documented, so the worst is assumed: rows first.
      const all: any[] = !this.shared ? [] : body.filter.value === 'data_source' ? [...this.sources.values()].filter((s) => this.opens(s.id)).map((s) => this.showSource(s))
        : [...this.rows().filter((p) => this.opens(p.ds)).map((p) => this.show(p)), ...this.notes.map(({ id, title }) => ({ object: 'page', id, parent: { type: 'workspace', workspace: true }, properties: { title: { type: 'title', title: [{ plain_text: title }] } } }))];
      return this.list(all, body);
    }
    if (route === '/databases' && method === 'POST') {
      const s = this.addSource(body.initial_data_source.properties, body.title[0].text.content);
      this.keys.get(this.key)?.add(s.id);
      return { object: 'database', id: s.db, data_sources: [{ id: s.id, name: s.title }] };
    }
    if (kind === 'databases' && ![...this.sources.values()].some((s) => s.db === id && this.opens(s.id))) throw new Refused(404, 'object_not_found', 'Could not find database with ID: ' + id);
    if (kind === 'databases') return { object: 'database', id, in_trash: this.databasesInTrash.has(id!), parent: { type: this.home.parent, [this.home.parent]: this.home.parent === 'workspace' ? true : this.home.parent === 'page_id' ? 'home' : 'column' } };
    if (kind === 'blocks' && !this.home.shared) throw new Refused(404, 'object_not_found', 'Could not find block with ID: ' + id);
    if (kind === 'blocks') return { object: 'block', id, in_trash: this.home.in_trash, parent: { type: 'page_id', page_id: 'home' } };
    if (kind === 'pages' && id === 'home' && this.home.shared) return { object: 'page', id, in_trash: this.home.in_trash, parent: { type: 'workspace', workspace: true } };
    if (kind === 'data_sources') {
      const s = this.source(id!);
      if (sub === 'query') return this.query(s, body, params ? params.split('&').map((x) => decodeURIComponent(x.split('=')[1]!)) : undefined);
      if (method === 'PATCH') this.setColumns(s, body.properties);
      return this.showSource(s);
    }
    if (route === '/pages' && method === 'POST') return this.show(this.addRow(this.source(body.parent.data_source_id).id, body.properties));
    if (kind === 'pages' && id) {
      const p = this.page(id);
      if (method === 'PATCH') {
        if (p.in_trash && body.in_trash !== false) { if (body.properties) throw bad("Can't edit block that is archived. You must unarchive the block before editing."); }
        if (body.properties) this.write(p, body.properties);
        if ('in_trash' in body) p.in_trash = body.in_trash;
        p.edited = this.now();
      }
      return this.show(p);
    }
    throw bad(method + ' ' + path);
  }
  /** One request. Throws TypeError when offline, like fetch(). */
  async handle(method: string, path: string, body: any, auth: string | null): Promise<{ status: number; json: any; headers?: Record<string, string> }> {
    const key = auth?.replace(/^Bearer /, '') ?? '';
    this.calls.push({ key, at: this.now(), method, path, body });
    await this.before?.(method, path, body, key);
    if (this.offline) throw new TypeError('Failed to fetch');
    const i = this.failures.findIndex((f) => f.method === method && f.path.test(path) && (!f.key || f.key === key));
    const failure = this.failures[i];
    if (failure && failure.times !== undefined ? --failure.times <= 0 : failure) this.failures.splice(i, 1);
    if (failure && !failure.after) return { status: failure.status, json: { code: 'mock', message: failure.message ?? 'mock' }, headers: failure.headers };
    try {
      if (key !== this.token && !this.keys.has(key)) throw new Refused(401, 'unauthorized', 'API token is invalid.');
      this.key = key;
      const json = this.run(method, path, body);
      // As documented for a 503 after a change was saved; other errors say nothing about it.
      const made = failure?.status === 503 && method === 'POST' && path === '/pages' ? { additional_data: { committed_resource_id: (json as any).id } } : {};
      if (failure) return { status: failure.status, json: { code: 'mock', message: 'mock', ...made }, headers: failure.headers };
      await this.after?.(method, path, body);
      return { status: 200, json };
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      return { status: e.status, json: { object: 'error', code: e.code, message: e.message } };
    }
  }
  fetch = async (url: string, init: any = {}) => {
    if (!url.startsWith('https://api.notion.com/v1/')) throw new Error('request to another address: ' + url);
    if (init.headers['Notion-Version'] !== '2025-09-03') throw new Error('wrong API version');
    const r = await this.handle(init.method, url.replace('https://api.notion.com/v1', ''), init.body ? JSON.parse(init.body) : undefined, init.headers.Authorization);
    return new Response(JSON.stringify(r.json), { status: r.status, headers: r.headers });
  };
}

export const plain = (cell: any): string => (cell?.rich_text ?? cell?.title ?? []).map((t: any) => t.plain_text).join('');
/** Cells as a person would type them. */
export const cell = {
  text: (s: string) => ({ rich_text: s ? [{ text: { content: s } }] : [] }),
  title: (s: string) => ({ title: s ? [{ text: { content: s } }] : [] }),
  number: (n: number | null) => ({ number: n }),
  select: (s: string | null) => ({ select: s ? { name: s } : null }),
  tags: (...names: string[]) => ({ multi_select: names.map((name) => ({ name })) }),
  url: (s: string | null) => ({ url: s }),
  image: (url: string | null) => ({ files: url ? [{ type: 'external', name: 'image', external: { url } }] : [] }),
};
