import './update.css';
import { BUILD_ID, RESTART_TRIED } from '../lib/build';
import { workerIsOld } from '../lib/messages';

/** Replacing the folder of OpenCart gives new pages, but Chrome can go on with the old worker until OpenCart is loaded again. Not done without
 *  asking: it closes every page of OpenCart, with what is being typed there. */
export async function mountUpdate(at: HTMLElement = document.body) {
  if (!(await workerIsOld())) return;
  const tried = (await browser.storage.local.get(RESTART_TRIED))[RESTART_TRIED] === BUILD_ID;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]>, ...kids: Node[]) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const p = (textContent: string) => el('p', { textContent });
  const button = el('button', { type: 'button', className: 'btn primary', textContent: tried ? 'Open Chrome\u2019s extensions page' : 'Restart OpenCart' });
  button.dataset.testid = 'restart';
  button.onclick = async () => {
    if (tried) return void browser.tabs.create({ url: 'chrome://extensions/' });
    button.disabled = true;
    await browser.storage.local.set({ [RESTART_TRIED]: BUILD_ID });
    browser.runtime.reload();
  };
  const box = el('div', { className: 'note update' }, el('p', {}, el('b', { textContent: tried ? 'The update is not finished' : 'Update is ready' })), ...(tried
    ? [p('The restart did not help. On Chrome\u2019s extensions page, switch on Developer mode, then press the round arrow on the OpenCart card.')]
    : [p('Finish what you are editing first: the restart closes all OpenCart pages. Then open OpenCart again.'),
      p('If it does not open, go to chrome://extensions and switch on Developer mode, or close Chrome completely and start it again. Your lists stay.')]), button);
  box.setAttribute('role', 'status');
  box.dataset.testid = 'update';
  at.prepend(box);
}
