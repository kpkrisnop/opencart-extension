import Dexie from 'dexie';
import { closeList, dbOf } from '../lib/db';
import { countToSort } from '../lib/purchases';
import { forgetList, getLists, known, localName, locked, MAIN, removedLists, type ListId } from '../lib/lists';
import { configKey, getConfig } from './notion';
import { mark } from './transfer';
import { CREATING, endSync, STATE, waiting, type SyncState } from './sync';

// "Remove from this computer". Only here: nothing is sent to Notion, so its database and everyone else who shares it keep everything.

/** What a person was told before saying yes. */
export interface Goes { items: number; /** Purchases nobody has sorted yet. They are only on this computer. */ toSort: number; /** Changes that are not in Notion yet. */ waiting: number; /** Connected to a Notion database. */ shared: boolean }
export async function whatGoes(list: ListId): Promise<Goes> {
  const c = await getConfig(await known(list)), ds = c?.token ? c.dataSourceId : undefined;
  return { items: await dbOf(list).items.count(), toSort: await countToSort(dbOf(list)), waiting: ds ? (await waiting(list, ds)).length : 0, shared: !!ds };
}

/** Runs in the worker, where the passes are. False: more would go than was said, and nothing was done. */
export async function removeList(list: ListId, told: Goes): Promise<boolean> {
  // Nobody can put an item on it or connect it between the count and the end of the list.
  const ok = await locked('items', () => locked('connect', async () => {
    if (list === MAIN) throw new Error('The first list cannot be removed.');
    const now = await whatGoes(list);
    if (now.items > told.items || now.toSort > told.toSort || now.waiting > told.waiting || now.shared !== told.shared) return false;
    await forgetList(list);
    return true;
  }));
  if (!ok) return false;
  // A request to Notion that gets no answer can hold up the rest for a minute, and Chrome can stop the worker before: the alarm starts it again.
  await browser.alarms.create('removed', { delayInMinutes: 1 });
  await Promise.race([clearRemoved(), new Promise((r) => setTimeout(r, 5000))]);
  return true;
}

let clearing: Promise<void> = Promise.resolve();
/** Deletes what is left of the lists that were removed. With each start of the worker, so a removal that was cut off is finished then. */
export function clearRemoved(): Promise<void> {
  const run = clearing.then(async () => { for (const id of await removedLists()) await clear(id); await mark(); });
  clearing = run.catch(() => {});
  return run;
}

async function clear(list: ListId): Promise<void> {
  closeList(list);
  await browser.storage.local.remove(configKey(list)); // first, and not the key itself: the pass that is under way asks for it before each request
  await endSync(list);
  await locked('connect', async () => {
    const all = await browser.storage.local.get(null), used = new Set<string | undefined>();
    for (const l of await getLists()) used.add((await getConfig(l.id))?.dataSourceId);
    // What the sync remembers is kept per Notion database. Another list may have that one by now.
    const own = Object.keys(all).filter((k) => k.startsWith(STATE) && (all[k] as SyncState).list === list).map((k) => k.slice(STATE.length)).filter((ds) => !used.has(ds));
    const left = Object.keys(all).filter((k) => (k.startsWith('moving:') ? k.slice('moving:'.length).split('>').includes(list) // of 1.7.0, see move.ts
      : k.startsWith(STATE) || k.startsWith(CREATING) ? own.some((ds) => k === STATE + ds || k.startsWith(CREATING + ds + ':'))
      : k.endsWith(':' + list)));
    if (left.length) await browser.storage.local.remove(left);
  });
  await Dexie.delete(localName(list));
}
