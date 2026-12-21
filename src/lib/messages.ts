import type { SyncRequest } from '../sinks/sync';

/** Messages sent to the background worker. */
export type Message =
  | ({ type: 'sync' } & SyncRequest)
  | { type: 'open-items'; ids: string[] };

export const send = (m: Message) => browser.runtime.sendMessage(m);
