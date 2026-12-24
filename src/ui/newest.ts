import './update.css';
import { send, workerIsOld } from '../lib/messages';
import { getNewest, GUIDE_URL, LATER_KEY, newerThanThis, NEWEST_KEY, RELEASE_URL } from '../lib/newest';
import { when } from './sync';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]>, ...kids: (Node | string)[]) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const link = (href: string, className: string, text: string, testid: string) => { const a = el('a', { href, className, target: '_blank', rel: 'noopener noreferrer' }, text); a.dataset.testid = testid; return a; };

/** Shows what make() gives while a newer version is out, until Later in any window. Never together with "Update is ready". */
async function follow(make: (version: string) => HTMLElement, put: (e: HTMLElement) => void) {
  if (await workerIsOld()) return;
  let shown = '', now: HTMLElement | undefined;
  const draw = async () => {
    const newer = newerThanThis(await getNewest()), later = (await browser.storage.local.get(LATER_KEY))[LATER_KEY];
    const version = newer === later ? '' : newer;
    if (version === shown) return;
    const focused = now?.contains(document.activeElement);
    now?.remove();
    now = undefined;
    if ((shown = version)) put((now = make(version)));
    // After Later with the keyboard, go on at the top of the page instead of nowhere.
    else if (focused) [...document.querySelectorAll<HTMLElement>('#root :is(a[href], button:not(:disabled))')].find((e) => e.checkVisibility())?.focus();
  };
  browser.storage.onChanged.addListener((changes) => { if (NEWEST_KEY in changes || LATER_KEY in changes) draw(); });
  await draw();
}

/** The note above the list. */
export const mountNewest = (root: HTMLElement) => follow((version) => {
  const later = el('button', { type: 'button', className: 'btn ghost', onclick: () => browser.storage.local.set({ [LATER_KEY]: version }) }, 'Later');
  later.dataset.testid = 'newer-later';
  const note = el('div', { className: 'note newer' }, el('p', {}, el('b', {}, `OpenCart ${version} is out.`), ` You have ${browser.runtime.getManifest().version}.`),
    el('div', {}, link(RELEASE_URL, 'btn secondary', 'Get it', 'newer-get'), link(GUIDE_URL, 'btn ghost', 'How to update', 'newer-how'), later));
  note.setAttribute('role', 'status');
  note.dataset.testid = 'newer';
  return note;
}, (note) => root.before(note));

/** The popup has one line in its black bar, under the name of the shop, so that nothing below moves. */
export const mountNewestLine = (at: HTMLElement) => follow((version) => link(RELEASE_URL, 'newer-line', `OpenCart ${version} is out`, 'newer-line'), (line) => at.append(line));

/** Settings: "Check now" and what the last check found, also after Later. */
export function mountNewestCheck(button: HTMLButtonElement, status: HTMLElement) {
  async function draw() {
    const st = await getNewest(), newer = newerThanThis(st);
    if (button.disabled) return;
    status.textContent = !st.at ? 'Not checked yet.' : [newer && `OpenCart ${newer} is out.`, st.failed ? st.failed + ' OpenCart tries again by itself.' : !newer && 'You have the newest version.',
      `Last check: ${when(new Date(st.at).toISOString())}.`].filter(Boolean).join(' ');
  }
  button.onclick = async () => {
    button.disabled = true;
    status.textContent = 'Checking for a new version…';
    // The worker from before an update does not know this message and answers nothing.
    const failed = await send({ type: 'check-newest' }).then((r) => (r ? r.error && `The check did not finish. Try again. (${r.error})` : 'Restart OpenCart first, then check again.'), (e) => `The check did not finish. Try again. (${e})`);
    button.disabled = false;
    await draw();
    if (failed) status.textContent = failed;
  };
  browser.storage.onChanged.addListener((changes) => { if (NEWEST_KEY in changes) draw(); });
  draw();
}
