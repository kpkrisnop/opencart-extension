import { explain } from '@/sinks/notion';
import { addKey, checkKey, type ShownKey } from '@/sinks/keys';

// What the cards of lists and of keys have in common.

export type Kid = Node | string;
export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: Kid[]) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids);
  return e;
};
export const button = (cls: string, testid: string, text: string, onclick?: (e: MouseEvent) => void, type = 'button') => {
  const b = el('button', { type, class: 'btn ' + cls, 'data-testid': testid }, text);
  if (onclick) b.addEventListener('click', onclick);
  return b;
};
export const message = (testid: string) => el('p', { class: 'msg', role: 'status', 'data-testid': testid });
/** Set only when it changed: a menu that is open closes when it is written to, and a screen reader repeats a text. */
export const put = (e: HTMLElement, text: string) => { if (e.textContent !== text) e.textContent = text; };
export const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
export const and = (names: string[]) => (names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1));

/** The name of a list or key. It is saved when the cursor leaves the field, or with Enter. Escape brings the old one back. */
export function nameField(id: string, testid: string, save: (typed: string) => Promise<unknown>) {
  const input = el('input', { id, class: 'field', autocomplete: 'off', maxlength: '60', 'aria-describedby': id + '-said', 'data-testid': testid });
  const said = el('span', { id: id + '-said', role: 'status', 'data-testid': testid + '-said' });
  /** The stored name as it was put into the field. Any other text there was typed and stays. */
  let shown = '', saving = false;
  const tell = (text: string, wrong = false) => {
    put(said, text);
    said.classList.toggle('wrong', wrong);
    input.setAttribute('aria-invalid', String(wrong));
  };
  async function go() {
    const typed = input.value;
    if (saving) return;
    if (typed.trim() === shown) { input.value = shown; return tell(''); }
    saving = true;
    try {
      await save(typed);
      shown = typed.replace(/\s+/g, ' ').trim();
      if (input.value === typed) input.value = shown;
      tell('Saved');
    } catch (e) { tell(explain(e), true); }
    saving = false;
  }
  input.addEventListener('change', go);
  input.addEventListener('input', () => tell(''));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); go(); }
    else if (e.key === 'Escape') { e.preventDefault(); input.value = shown; tell(''); }
  });
  return {
    input, tell,
    els: [el('div', { class: 'named' }, el('label', { for: id }, 'Name'), said), input],
    draw(name: string) {
      if (input.value === shown) input.value = name;
      shown = name;
    },
  };
}

/** The form for a new key. done: the key works and is stored. */
export function keyForm(at: string, done: (key: ShownKey, there: boolean) => void, closed: () => void) {
  const token = el('input', { id: 'token-' + at, class: 'field', type: 'password', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': `token-help-${at}`, 'data-testid': 'token' });
  const name = el('input', { id: 'key-name-' + at, class: 'field', autocomplete: 'off', maxlength: '60', placeholder: 'For example Family', 'aria-describedby': `key-name-help-${at}`, 'data-testid': 'key-name' });
  const save = button('primary', 'save-key', 'Add key', undefined, 'submit'), msg = message('key-msg');
  // Only on the page while it is open: Chrome offers passwords for a field that is there.
  const box = el('div'), form = el('form', { class: 'box', 'data-testid': 'key-form' },
    el('label', { for: token.id }, 'Notion key (API token)'), token,
    el('p', { id: `token-help-${at}`, class: 'help' }, 'Like a password: anyone who has it can read, change and delete the whole list. Kept only in this browser and sent only to api.notion.com.'),
    el('label', { for: name.id }, 'Name'), name,
    el('p', { id: `key-name-help-${at}`, class: 'help' }, 'Only you see it. Without a name, the key gets the name of its connection in Notion.'),
    el('div', { class: 'line' }, save, button('ghost', 'key-cancel', 'Cancel', () => close())), msg);
  box.hidden = true;
  // Counts up when the form is closed: a late answer then stores nothing.
  let turn = 0;
  function close() {
    turn++;
    box.hidden = true;
    form.remove();
    token.value = name.value = '';
    put(msg, '');
    save.disabled = false;
    put(save, 'Add key');
    closed();
  }
  form.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const mine = ++turn, typed = token.value.trim();
    save.disabled = true;
    put(save, 'Checking the key…');
    put(msg, '');
    try {
      const about = await checkKey(typed);
      if (mine !== turn) return;
      const r = await addKey(typed, name.value, about);
      if (mine !== turn) return;
      close();
      done(r.key, r.there);
    } catch (e) {
      if (mine !== turn) return;
      put(msg, explain(e));
      save.disabled = false;
      put(save, 'Add key');
    }
  });
  return { el: box, close, open() { box.append(form); box.hidden = false; token.focus(); } };
}

/** What unfolds below the line of a card. The whole line opens it for the mouse, the button with the pencil for everyone. */
export function folding(row: HTMLElement, pen: HTMLButtonElement, body: HTMLElement, changed: (open: boolean) => void) {
  const set = (open: boolean) => {
    if (open !== !!body.hidden) return;
    body.hidden = !open;
    row.classList.toggle('open', open);
    pen.setAttribute('aria-expanded', String(open));
    pen.title = open ? 'Close' : 'Edit';
    changed(open);
  };
  body.hidden = true;
  pen.setAttribute('aria-expanded', 'false');
  pen.setAttribute('aria-controls', body.id);
  pen.title = 'Edit';
  row.addEventListener('click', (e) => { if (e.detail < 2) set(!!body.hidden); }); // not the second click of a double click
  return { set, get open() { return !body.hidden; } };
}
