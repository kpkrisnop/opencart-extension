// What the two daily checks share: the one for shops (shops.ts) and the one for OpenCart itself (newest.ts).

const TIMEOUT_MS = 15_000, MAX_BYTES = 200_000, DAY_MS = 24 * 60 * 60_000;

/** The file arrived, but cannot be used. Any other error means it did not arrive. */
export class Broken extends Error {}
/** It was reached, but gave no file: not there, or asked too often. */
export class Refused extends Error {}

/** Gets JSON without saying anything about the user. */
export async function download(url: string): Promise<unknown> {
  const res = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok || !res.body) throw new Refused('HTTP ' + res.status);
  const reader = res.body.getReader(), utf8 = new TextDecoder();
  let text = '', size = 0;
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    if ((size += part.value.byteLength) > MAX_BYTES) { reader.cancel().catch(() => {}); throw new Broken('too large'); }
    text += utf8.decode(part.value, { stream: true });
  }
  try { return JSON.parse(text + utf8.decode()); } catch { throw new Broken('not JSON'); }
}

/** Whether a day has passed since then. Also when the clock was set back. */
export function dayPassed(since = 0): boolean {
  const age = Date.now() - since;
  return age < 0 || age >= DAY_MS;
}
