import './sync.css';
import { liveQuery } from 'dexie';
import { dbOf, deleteItems } from '../lib/db';
import type { ListId } from '../lib/lists';
import { send, workerIsOld } from '../lib/messages';
import { configKey, getConfig, getStop, type Stop } from '../sinks/notion';
import { bothHave, getState, mixedWith, STATE, stopText, waiting, type SyncState } from '../sinks/sync';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: Node[]) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids);
  return e;
};
/** Set only when it changed, so a screen reader does not repeat it every minute. */
const say = (e: HTMLElement, text: string) => { if (e.textContent !== text) e.textContent = text; e.hidden = !text; };

export const when = (iso: string) => {
  const d = new Date(iso), time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ', ' + time;
};

/** What is wrong, in plain words. Names come from shop pages and Notion, so this is shown as text only. */
export function problems(st: SyncState): string {
  const failed = st.failed.slice(0, 3).map((f) => (f.name ? `"${f.name.slice(0, 60)}": ` : '') + f.error);
  return [
    st.error,
    st.missing.length && `Notion has no usable column ${st.missing.map((c) => `"${c}"`).join(', ')}. Someone renamed, deleted or changed it. Change it back in Notion, or click Add missing columns in Settings. The other columns still sync.`,
    st.double?.length && `Notion has two rows for ${st.double.slice(0, 3).map((n) => `"${n.slice(0, 60)}"`).join(', ')}. OpenCart uses only the older one. Check both rows, for example for "bought", correct the older one, then delete the newer one in Notion.`,
    failed.length && `${st.failed.length} item${st.failed.length === 1 ? '' : 's'} could not be synced and will be tried again. ${failed.join(' ')}`,
  ].filter(Boolean).join(' ');
}

/** Status line with Refresh and errors; hidden while Notion is not connected. read: also read Notion now and every minute while the page is visible. */
export function mountSync({ list, read }: { list: ListId; read: boolean }) {
  const state = el('span', { 'data-testid': 'sync-state' });
  const button = el('button', { type: 'button', class: 'btn ghost', 'data-testid': 'sync-refresh' });
  button.textContent = 'Refresh';
  const error = el('p', { class: 'note bad', role: 'alert', 'data-testid': 'sync-error' });
  const box = el('div', { class: 'sync', 'data-testid': 'sync' }, el('div', { class: 'sync-line' }, state, button), error);
  box.hidden = true;

  /** The sync could not even store its state, so the reason is only in the answer. */
  let broken = '';
  let ds: string | null = null, left = 0, sub: { unsubscribe(): void } | undefined;
  /** It was found in the database of another list. mixed: how many items are on both. */
  let stop: Stop | undefined, mixed = 0;
  async function draw() {
    if (stop) { say(state, 'Notion: stopped'); return say(error, stopText(stop, mixed)); }
    const at = ds;
    if (!at) return;
    const st = await getState(at);
    if (at !== ds) return;
    say(state, [st.at ? `Notion: last synced ${when(st.at)}` : 'Notion: not synced yet', left ? `${left} change${left === 1 ? '' : 's'} waiting` : ''].filter(Boolean).join(' · '));
    say(error, broken || problems(st));
  }
  const ask = (m: { full?: boolean; maxAge?: number }) => (ds ? send({ type: 'sync', list, ...m }).then((r) => { broken = r?.error && !('synced' in r) ? r.error : ''; return draw(); }).catch(() => {}) : Promise.resolve());
  const open = () => { if (read && document.visibilityState === 'visible') ask({ full: true, maxAge: 10_000 }); };
  async function connect() {
    const halted = await getStop(list), c = await getConfig(list), now = (c?.token && c.dataSourceId) || null;
    const why = c && !now ? halted : undefined;
    if (now === ds && why?.ds === stop?.ds) return;
    ds = now;
    stop = why;
    box.hidden = !ds && !stop;
    button.hidden = !!stop;
    sub?.unsubscribe();
    if (stop) {
      const other = stop.list;
      mixed = await mixedWith(list, other);
      if (mixed) sub = liveQuery(() => bothHave(list, other)).subscribe({ next: (n) => { mixed = n; draw(); }, error: () => {} });
      return draw();
    }
    if (!ds) return;
    const at = ds;
    sub = liveQuery(() => waiting(list, at)).subscribe({ next: (ids) => { left = ids.length; draw(); }, error: () => {} });
    draw();
    open();
  }
  button.onclick = async () => {
    button.disabled = true;
    button.textContent = 'Refreshing…';
    await ask({ full: true });
    button.disabled = false;
    button.textContent = 'Refresh';
    draw();
  };
  browser.storage.onChanged.addListener((changes) => {
    if (configKey(list) in changes) connect();
    if (Object.keys(changes).some((k) => k.startsWith(STATE))) draw();
  });
  if (read) {
    document.addEventListener('visibilitychange', open);
    setInterval(() => { if (document.visibilityState === 'visible') ask({ maxAge: 50_000 }); }, 60_000);
  }
  connect();
  return { el: box, connected: () => !!ds };
}

/** Delete lines here and, when Notion is connected, move their rows to its trash. by: what takeBack needs. Not with the worker from before an update:
 *  its sync does not know Undo. */
export async function removeItems(list: ListId, ids: string[]): Promise<{ n: number; by: string }> {
  const c = await getConfig(list), by = crypto.randomUUID();
  const n = await deleteItems(ids, c?.token ? c.dataSourceId : null, dbOf(list), by);
  send({ type: 'sync', list }).catch(() => {});
  return { n, by: n && !(await workerIsOld()) ? by : '' };
}
