import { getYourName, setYourName } from '../lib/db';
import { getLists, type ListId } from '../lib/lists';
import { countUnnamed, nameItems } from '../lib/names';

/** The form for "Your name", in Settings and on the welcome page. It offers to put the name on items saved before there was one, as long as there are any.
 *  list: where those items are. older: how many. atOnce: the name is saved when the cursor leaves the field, and the button is there only for the offer.
 *  Gives a function that counts again. */
export function mountName(list: ListId, form: HTMLFormElement, msg: HTMLElement, saved: () => void = () => {}, older: (n: number) => void = () => {}, atOnce = false) {
  const input = form.querySelector('input')!, button = form.querySelector('button')!;
  const tick = Object.assign(document.createElement('input'), { type: 'checkbox' }), text = document.createElement('span'), count = document.createElement('strong');
  tick.dataset.testid = 'name-older';
  const offer = document.createElement('label');
  offer.className = 'offer';
  offer.hidden = true;
  text.append(count, ' Put my name on them. Tick this only if you saved them yourself, not if they came from another person or from a file.');
  offer.append(tick, text);
  button.before(offer);

  /** The stored name as it was put into the field. Any other text there was typed and stays. */
  let shown = '';
  async function draw() {
    const name = await getYourName();
    if (input.value === shown) input.value = name;
    shown = name;
    const n = await countUnnamed(list), lists = await getLists(), me = lists.length > 1 && lists.find((l) => l.id === list);
    offer.hidden = !n;
    button.hidden = atOnce && !n;
    count.textContent = `${n} ${n === 1 ? 'item' : 'items'} ${me ? `on the list "${me.name}"` : 'on this computer'} without a name.`;
    older(n);
  }
  form.addEventListener('submit', (e) => { e.preventDefault(); return save(); });
  if (atOnce) input.addEventListener('change', () => { if (input.value.trim() !== shown) save(true); });
  /** left: the cursor is somewhere else by now, and stays there. */
  async function save(left = false) {
    try {
      // Not typed here: the name can have been changed on another page.
      const name = (input.value === shown && (await getYourName())) || input.value.trim();
      if (!name) {
        msg.textContent = 'Type your name. OpenCart needs it to save items.';
        if (!left) input.focus();
        return;
      }
      // Leaving the field is no answer to the offer.
      const n = !left && !offer.hidden && tick.checked ? await nameItems(name, list) : 0;
      await setYourName(name);
      input.value = shown = name;
      if (!left) tick.checked = false;
      msg.textContent = `Saved. New items say "added by ${name}".${n ? ` ${n} older item${n === 1 ? ' has' : 's have'} it too.` : ''}`;
      await draw();
      saved();
    } catch (err) { msg.textContent = 'Could not save: ' + ((err as Error).message ?? err); }
  }
  browser.storage.onChanged.addListener((changes) => {
    if (!('yourName' in changes)) return;
    if (changes.yourName!.newValue !== shown) msg.textContent = '';
    draw();
  });
  draw().catch((e) => { msg.textContent = 'Could not read the list: ' + e; });
  return draw;
}
