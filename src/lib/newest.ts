import { z } from 'zod';
import { Broken, dayPassed, download, Refused } from './daily';

// Whether a newer OpenCart was released. The background worker asks GitHub; the pages only read what it stored. Nothing is downloaded or installed.

const REPO = 'kpkrisnop/opencart-extension';
/** The newest release, not the code on main: OpenCart.zip is made some minutes later. */
export const ASK_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
/** The addresses that people open. Never taken from the answer. */
export const RELEASE_URL = `https://github.com/${REPO}/releases/latest`, GUIDE_URL = `https://github.com/${REPO}/blob/main/docs/install.md#4-updates`;

/** The only parts of the answer that are used: three numbers, of a release that is neither a draft nor a test version. */
const ReleaseSchema = z.object({ tag_name: z.string().regex(/^v?(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){2}$/), draft: z.literal(false), prerelease: z.literal(false) });

export interface NewestState {
  /** The newest release at the last check that worked. */
  version?: string;
  /** The last check that got an answer, also one that could not be used. */
  full?: number;
  /** The last check, and what went wrong in it. */
  at?: number;
  failed?: string;
}
/** browser.storage.local keys. LATER: the version whose message was put away. An entry of its own, because the pages write it and the worker writes the other. */
export const NEWEST_KEY = 'newest', LATER_KEY = 'newestLater';
export const getNewest = async (): Promise<NewestState> => ((await browser.storage.local.get(NEWEST_KEY))[NEWEST_KEY] as NewestState | undefined) ?? {};

/** Compared as numbers, part by part: 1.10.0 is newer than 1.9.0. */
export function isNewer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number)) as [number[], number[]];
  const i = x.findIndex((n, i) => n !== y[i]);
  return i >= 0 && x[i]! > (y[i] ?? 0);
}
/** The newer version, or '' when this one is the newest that is known. Compared at each use, so after the update it is '' at once. */
export const newerThanThis = ({ version }: NewestState): string => (version && isNewer(version, browser.runtime.getManifest().version) ? version : '');

async function check(): Promise<void> {
  const before = await getNewest();
  let now: NewestState;
  try {
    const { data } = ReleaseSchema.safeParse(await download(ASK_URL));
    if (!data) throw new Broken('not a release');
    now = { version: data.tag_name.replace('v', ''), full: Date.now() };
  } catch (e) {
    // Not reached or refused: "full" stays old, so the next alarm tries again.
    now = { ...before, ...(e instanceof Broken && { full: Date.now() }), failed: e instanceof Broken ? 'The answer from GitHub could not be read.' : e instanceof Refused ? 'GitHub gives no answer to this now.' : 'No answer from GitHub. Check the internet connection.' };
  }
  await browser.storage.local.set({ [NEWEST_KEY]: { ...now, at: Date.now() } });
}

let running: Promise<void> | undefined;
/** Ask now. Two callers at the same time share one check. */
export const checkNewest = (): Promise<void> => (running ??= check().finally(() => { running = undefined; }));
/** Called by the hourly alarm of shops.ts. Offline it waits for the next one. */
export async function checkNewestIfDue(): Promise<void> {
  if (navigator.onLine !== false && dayPassed((await getNewest()).full)) await checkNewest();
}
