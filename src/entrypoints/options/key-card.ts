import { icon } from '@/ui/icons';
import { LIST_COLORS, type List } from '@/lib/lists';
import { explain } from '@/sinks/notion';
import { removeKey, renameKey, replaceKey, type ShownKey } from '@/sinks/keys';
import { question } from '@/ui/move';
import { and, button, el, folding, many, message, nameField, put } from './parts';

/** A list that uses the key, with the name of its database. */
export interface User { list: List; database: string }

/** One Notion key: its name, workspace and lists. The key itself is never shown. removed: what to say after it is gone. */
export function keyCard(first: ShownKey, removed: (text: string) => void, replaced: (lists: List[]) => void) {
  const id = first.id;
  let key = first, users: User[] = [];
  const name = el('b'), workspace = el('small'), by = el('span', { class: 'by', 'data-testid': 'key-users' });
  const pen = button('icon pen', 'key-edit', '');
  pen.append(icon('pencil'));
  const row = el('div', { class: 'list-row', 'data-testid': 'key-row' }, el('span', {}, name, ' ', workspace), by, pen);

  const field = nameField('key-' + id, 'key-rename', (typed) => renameKey(id, typed)), msg = message('key-card-msg');
  const token = el('input', { id: 'new-' + id, class: 'field', type: 'password', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'new-help-' + id, 'data-testid': 'new-token' });
  const label = el('label', { for: token.id }), help = el('p', { id: 'new-help-' + id, class: 'help' }), save = button('primary', 'save-replace', 'Replace', undefined, 'submit');
  const form = el('form', {}, label, token, help, el('div', { class: 'line' }, save, button('ghost', 'replace-cancel', 'Cancel', () => shut(true))));
  const replace = button('secondary', 'replace-key', 'Replace the key', () => { shut(); slot.append(form); acts.hidden = true; put(msg, ''); token.focus(); });
  const remove = button('ghost erase', 'remove-key', 'Remove this key', () => ask());
  const acts = el('div', { class: 'line' }, replace, remove), slot = el('div');
  const body = el('div', { id: 'key-body-' + id, class: 'body' }, el('div', { class: 'part' }, ...field.els), el('div', { class: 'part' }, slot, acts, msg));
  const fold = folding(row, pen, body, (open) => { if (!open) { shut(); field.tell(''); put(msg, ''); } });
  const card = el('li', { class: 'card key', 'data-testid': 'key-card' }, row, body);

  // Counts up when the form is closed. A replacement that has begun to be stored is not stopped by it.
  let turn = 0;
  function shut(back = false) {
    turn++;
    token.value = '';
    save.disabled = false;
    put(save, 'Replace');
    slot.replaceChildren();
    acts.hidden = false;
    if (back) replace.focus();
  }
  form.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); shut(true); } });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const mine = ++turn;
    save.disabled = true;
    put(save, 'Checking the key…');
    put(msg, '');
    try {
      const lists = await replaceKey(id, token.value, () => mine === turn);
      if (!lists) return;
      if (mine === turn) shut(true);
      put(msg, `Replaced. ${lists.length ? `${and(lists.map((l) => l.name))} ${lists.length === 1 ? 'uses' : 'use'} the new key now.` : 'The new key works.'}`);
      replaced(lists);
    } catch (e) {
      if (mine !== turn) return;
      put(msg, explain(e));
      save.disabled = false;
      put(save, 'Replace');
    }
  });

  function ask(first?: string) {
    shut();
    put(msg, '');
    acts.hidden = true;
    const told = users.map((u) => u.list), names = and(told.map((l) => `"${l.name}"`)), one = told.length === 1;
    question('remove-key', `Remove the key "${key.name}"?`, [...(first ? [first] : []), ...(told.length
      ? [`${names} ${one ? 'uses' : 'use'} it. Without the key, ${one ? 'this list is' : 'these lists are'} no longer synced.`, `All items stay on this computer, and nothing is deleted in Notion. You can connect ${one ? 'the list' : 'the lists'} again with another key.`]
      : ['No list uses it. It is deleted from this browser. In Notion it still works until you delete it there.'])],
      'Keep the key', told.length ? `Remove and disconnect ${many(told.length, 'list')}` : 'Remove', async (yes) => {
        acts.hidden = false;
        if (!yes) return remove.focus();
        try {
          if (await removeKey(id, told.map((l) => l.id))) removed(`The key "${key.name}" was removed.${told.length ? ` ${names} ${one ? 'is' : 'are'} now only on this computer.` : ''}`);
          else ask('Another list uses the key by now. Look at it again.');
        } catch (e) { put(msg, explain(e)); }
      }, { danger: true }).show((box) => slot.replaceChildren(box));
  }

  return {
    el: card, open: () => fold.set(true), focus: () => pen.focus(), say: (text: string) => put(msg, text),
    draw(now: ShownKey, by_: User[]) {
      key = now;
      users = by_;
      put(name, key.name);
      put(workspace, key.workspace ? 'Workspace: ' + key.workspace : 'Workspace not known yet');
      by.replaceChildren(...(users.length ? [el('small', {}, 'Used by'), ...users.map(({ list }) => { const sign = el('i'); sign.style.background = LIST_COLORS[list.color]; return el('span', {}, sign, list.name); })] : [el('small', {}, 'Not used')]));
      pen.setAttribute('aria-label', 'Settings of the key ' + key.name);
      field.draw(key.name);
      put(label, `New key for "${key.name}"`);
      put(help, users.length ? `OpenCart first checks that the new key can open ${and(users.map((u) => `"${u.database}"`))}. If not, the old key stays.` : 'OpenCart first checks that the new key works. If not, the old key stays.');
    },
  };
}
