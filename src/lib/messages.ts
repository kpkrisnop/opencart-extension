import { settleClash } from '../sinks/notion';
import type { Goes } from '../sinks/remove';
import type { SyncRequest } from '../sinks/sync';
import type { MoveOrder } from '../sinks/transfer';
import { BUILD_ID } from './build';
import { MAIN, type ListId } from './lists';
import type { OpenHow } from './open-tabs';

/** Messages sent to the background worker. One without a list comes from a page that was open before the update: it means the first list. */
export type Message =
  | ({ type: 'sync'; list: ListId } & SyncRequest)
  | { type: 'open-items'; list: ListId; ids: string[]; how?: OpenHow }
  | { type: 'remove-list'; list: ListId; told: Goes }
  | { type: 'move'; key: string; order: MoveOrder }
  | { type: 'update-shops' }
  /** Look for a newer OpenCart now. Answered with true. */
  | { type: 'check-newest' }
  /** Answered with the build id. 1.6.1 answers null. */
  | { type: 'version' }
  /** From the worker to all pages: a page with unsaved changes to one of these answers with the name of the item. */
  | { type: 'unsaved'; list: ListId; ids: string[] }
  /** To the side panel of this window, when it is open. */
  | { type: 'show-list'; list: ListId; window?: number }
  /** To an open welcome page. */
  | { type: 'enter-name' };

/** undefined: not known yet. It cannot change while this page is open: a new worker comes with a restart, which closes it. */
let old: boolean | undefined = BUILD_ID ? undefined : false, asking: Promise<boolean> | undefined;
/** Whether the worker is still that of another build. No answer: not known, and asked again the next time. */
export async function workerIsOld(): Promise<boolean> {
  if (old !== undefined) return old;
  asking ??= browser.runtime.sendMessage({ type: 'version' } satisfies Message).then((id) => (old = id !== BUILD_ID), () => false).finally(() => { asking = undefined; });
  return asking;
}
export const RESTART_FIRST = 'OpenCart was updated and must be restarted before this list can sync.';

/** An old worker may know only the first list, and would take a message about another one for that. So it hears nothing about the others.
 *  With the right worker the message goes out at once: the popup can close right after this. */
export const send = (m: Message) => (old === false || (m.type !== 'sync' && m.type !== 'open-items') ? browser.runtime.sendMessage(m) : sendChecked(m));
async function sendChecked(m: Message & { list: ListId }) {
  if (await workerIsOld()) {
    if (m.list !== MAIN) return { error: RESTART_FIRST };
    await settleClash(); // it does not look for one itself
  }
  return browser.runtime.sendMessage(m);
}
