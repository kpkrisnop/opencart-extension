import { z } from 'zod';
import { AdapterSchema, SiteSchema, VersionSchema } from './adapter-schema';
import { bundled, getShops, newest, SHOPS_KEY, type ShopProblem, type ShopsState } from './adapters';

// Newer adapters, downloaded by the background worker from the public repository. Nothing about the user is sent.

export const SHOPS_URL = 'https://raw.githubusercontent.com/kpkrisnop/opencart-extension/main/adapters/';
const TIMEOUT_MS = 15_000, MAX_BYTES = 200_000, DAY_MS = 24 * 60 * 60_000, ALARM = 'shops';

/** One line of adapters/index.json. The file name goes into an address, so it is checked strictly. */
const EntrySchema = z.object({
  file: z.string().regex(/^(?!(?:index|schema)\.json$)[a-z0-9][a-z0-9-]{0,60}\.json$/),
  site: SiteSchema,
  version: VersionSchema,
});
type Entry = z.infer<typeof EntrySchema>;

/** The file arrived, but cannot be used. Any other error means it did not arrive. */
class Broken extends Error {}

async function download(file: string): Promise<unknown> {
  const res = await fetch(SHOPS_URL + file, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
  const reader = res.body.getReader(), utf8 = new TextDecoder();
  let text = '', size = 0;
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    if ((size += part.value.byteLength) > MAX_BYTES) { reader.cancel().catch(() => {}); throw new Broken('too large'); }
    text += utf8.decode(part.value, { stream: true });
  }
  try { return JSON.parse(text + utf8.decode()); } catch { throw new Broken('not JSON'); }
}

/** The lines that can be read; one bad line does not stop the others. */
export function readIndex(json: any): { entries: Entry[]; bad: number } {
  if (!Array.isArray(json?.adapters)) throw new Broken('not an index');
  const entries = (json.adapters as unknown[]).flatMap((x) => EntrySchema.safeParse(x).data ?? []);
  return { entries, bad: json.adapters.length - entries.length };
}

/** The file has an option, or a word where only some words are allowed, that this program does not know: it was written for a newer one. */
const isNewer = (issues: readonly z.core.$ZodIssue[]): boolean => issues.some((i) =>
  i.code === 'unrecognized_keys' || (i.code === 'invalid_value' && typeof i.input === 'string') || (i.code === 'invalid_union' && i.errors.some(isNewer)));

/** Waiting helps: GitHub keeps old copies for some minutes, and a download can fail. */
const passes = (p: ShopProblem) => p.why === 'late' || p.why === 'unreachable';

/** again: the hourly second try. Files that were refused for what is in them are then not downloaded again. */
async function check(again: boolean): Promise<void> {
  const before = await getShops();
  const save = (st: ShopsState) => browser.storage.local.set({ [SHOPS_KEY]: { ...st, at: Date.now() } });
  let index: ReturnType<typeof readIndex>;
  try { index = readIndex(await download('index.json')); } catch (e) {
    const broken = e instanceof Broken; // not reached: "full" stays old, so the next alarm tries again
    return save({ ...before, ...(broken && { full: Date.now() }), result: `${broken ? 'The list of shop updates could not be read.' : 'Could not reach the shop updates. Check the internet connection.'} OpenCart tries again by itself and keeps working with the versions shown here.` });
  }
  const use = new Map(newest(bundled, before.downloaded).map((a) => [a.site, a]));
  const problems: Record<string, ShopProblem> = {}, updated = new Set<string>();
  const old = (e: Entry) => e.version <= (use.get(e.site)?.version ?? 0);
  await Promise.all(index.entries.filter((e) => !old(e)).map(async (e) => {
    const refuse = (why: ShopProblem['why']) => { problems[e.site] = { version: e.version, why }; };
    const known = before.problems[e.site];
    if (again && known?.version === e.version && !passes(known)) return refuse(known.why);
    try {
      const json: any = await download(e.file);
      if (json?.site !== e.site || !VersionSchema.safeParse(json.version).success) return refuse('broken');
      if (json.version !== e.version) return refuse('late');
      const r = AdapterSchema.safeParse(json, { reportInput: true });
      if (!r.success) return refuse(isNewer(r.error.issues) ? 'newer' : 'broken');
      if (old(e)) return; // the index names this shop twice
      use.set(e.site, r.data);
      updated.add(e.site);
    } catch (err) { refuse(err instanceof Broken ? 'broken' : 'unreachable'); }
  }));
  const waiting = Object.values(problems).filter(passes).length, refused = Object.keys(problems).length - waiting + index.bad;
  await save({
    full: again ? before.full : Date.now(),
    downloaded: [...use.values()].filter((a) => !bundled.includes(a)),
    problems,
    result: [
      updated.size ? `Updated: ${[...updated].sort().join(', ')}.` : refused || waiting ? 'No shop was updated.' : 'Everything is up to date.',
      refused ? `${refused} update${refused === 1 ? '' : 's'} could not be used.` : '',
      waiting ? `${waiting} update${waiting === 1 ? ' is' : 's are'} not there yet. OpenCart tries again within an hour.` : '',
    ].filter(Boolean).join(' '),
  });
}

let running: Promise<void> | undefined;
/** Look for updates now. Two callers at the same time share one check. */
export const updateShops = (again = false): Promise<void> => (running ??= check(again).finally(() => { running = undefined; }));

/** Called by the hourly alarm: the daily check, or a second try for what was not there yet. Offline it waits for the next alarm. */
export async function updateIfDue(): Promise<void> {
  if (navigator.onLine === false) return;
  const st = await getShops(), age = Date.now() - (st.full ?? 0);
  const daily = age < 0 || age >= DAY_MS; // below 0: the clock was set back
  if (daily || Object.values(st.problems).some(passes)) await updateShops(!daily);
}

/** Chrome drops alarms at times, so each start of the worker makes sure there is one. It rings every hour and mostly does nothing; that way a check missed while Chrome was closed is made up soon. */
export function watchShops() {
  const ensure = async () => { if (!(await browser.alarms.get(ALARM))) await browser.alarms.create(ALARM, { delayInMinutes: 1, periodInMinutes: 60 }); };
  browser.alarms.onAlarm.addListener((a) => { if (a.name === ALARM) updateIfDue().catch((e) => console.error('OpenCart: shop updates', e)); });
  // Only to start the worker when Chrome starts.
  browser.runtime.onStartup.addListener(() => { ensure(); });
  ensure();
}
