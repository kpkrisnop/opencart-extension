import type { SyncRequest } from '../sinks/sync';

/** Messages sent to the background worker. */
export type Message =
  | ({ type: 'sync' } & SyncRequest)
  | { type: 'open-items'; ids: string[] }
  | { type: 'update-shops' }
  /** To an open welcome page. */
  | { type: 'enter-name' };

export const send = (m: Message) => browser.runtime.sendMessage(m);
