import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { dbOf } from '../src/lib/db';
import { MAIN } from '../src/lib/lists';
import { COLORS, colorsKey, setNotionColors } from '../src/lib/choices';
import { emptyExtracted } from '../src/lib/extracted';
import { toItem } from '../src/lib/merge';
import type { Item } from '../src/lib/schema';
import { mountApp } from '../src/ui/app';
import { colorOf, followColors } from '../src/ui/chips';
import { facets, filterItems, emptyFilters, withTag } from '../src/ui/logic';
import { picker, type PickerOpts } from '../src/ui/picker';
import { apart, ratio, tokens } from './contrast';

const db = dbOf(MAIN);

const mk = (n: string, o: Partial<Item> = {}): Item => ({ ...toItem({ ...emptyExtracted(), name: 'Item ' + n, price: 10, currency: 'THB', url: 'https://x.test/' + n, productId: n, qty: 1 }, { site: 's', capturedFrom: 'item', adapterVersion: null }), id: n, ...o });
const until = (ok: () => unknown) => vi.waitFor(async () => { if (!(await ok())) throw new Error('not yet'); });

const press = (input: HTMLInputElement, key: string, init: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  input.dispatchEvent(e);
  return e;
};
const type = (input: HTMLInputElement, text: string) => { input.focus(); input.value = text; input.dispatchEvent(new Event('input', { bubbles: true })); };
const chips = (p: { el: HTMLElement }) => [...p.el.querySelectorAll('.pk-chip .chip-name')].map((c) => c.textContent);
const menu = (p: { el: HTMLElement }) => p.el.querySelector<HTMLElement>('.pk-menu')!;
const optionsOf = (p: { el: HTMLElement }) => [...menu(p).querySelectorAll('[role=option]')].map((o) => o.textContent);

describe('picker', () => {
  let names = ['Desk', 'garage', 'kitchen'];
  const make = (o: Partial<PickerOpts> = {}) => {
    const p = picker({ kind: 'tags', multi: true, create: true, label: 'Tags', testid: 't', options: () => names, ...o });
    document.body.replaceChildren(p.el);
    return p;
  };
  beforeEach(() => { names = ['Desk', 'garage', 'kitchen']; fakeBrowser.reset(); });

  it('shows the existing choices on focus, filters as you type, and keeps the ARIA combobox wiring', () => {
    const p = make();
    expect(p.input.getAttribute('role')).toBe('combobox');
    expect(p.input.getAttribute('aria-expanded')).toBe('false');
    p.input.focus();
    expect(p.input.getAttribute('aria-expanded')).toBe('true');
    expect(menu(p).getAttribute('role')).toBe('listbox');
    expect(menu(p).id).toBe(p.input.getAttribute('aria-controls'));
    expect(optionsOf(p)).toEqual(['Desk', 'garage', 'kitchen']);
    expect(p.input.hasAttribute('aria-activedescendant')).toBe(false); // nothing highlighted yet: Enter picks nothing
    type(p.input, 'GA');
    expect(optionsOf(p)).toHaveLength(2);
    expect(optionsOf(p)[0]).toBe('garage');
    const opts = menu(p).querySelectorAll('[role=option]');
    expect(p.input.getAttribute('aria-activedescendant')).toBe(opts[0]!.id); // the first match, as in Notion
    press(p.input, 'ArrowDown');
    expect(p.input.getAttribute('aria-activedescendant')).toBe(opts[1]!.id);
    expect(menu(p).querySelectorAll('[aria-selected=true]')).toHaveLength(1);
  });

  it('Enter takes the first match, best start first; a comma keeps what was typed', () => {
    names = ['gift', 'tools'];
    const p = make();
    type(p.input, 't');
    expect(optionsOf(p).slice(0, 2)).toEqual(['tools', 'gift']);
    press(p.input, 'Enter');
    expect(p.get()).toEqual(['tools']);
    type(p.input, 'gi');
    press(p.input, ',');
    expect(p.get()).toEqual(['tools', 'gi']);
  });

  it('arrow keys and Enter pick; Create makes a new name; Enter on nothing does nothing', () => {
    const p = make();
    p.input.focus();
    press(p.input, 'Enter');
    expect(chips(p)).toEqual([]);
    press(p.input, 'ArrowDown');
    press(p.input, 'ArrowDown');
    press(p.input, 'Enter');
    expect(chips(p)).toEqual(['garage']);
    type(p.input, 'brand new');
    expect(optionsOf(p).at(-1)).toContain('brand new');
    press(p.input, 'Enter');
    expect(p.get()).toEqual(['garage', 'brand new']);
    press(p.input, 'ArrowUp'); // wraps without throwing
  });

  it('a comma works like Enter, also in pasted text; the rest stays in the box and counts on Save', () => {
    const p = make();
    type(p.input, 'tools');
    const e = press(p.input, ',');
    expect(e.defaultPrevented).toBe(true);
    expect(chips(p)).toEqual(['tools']);
    expect(p.input.value).toBe('');
    type(p.input, 'a, b, c');
    expect(chips(p)).toEqual(['tools', 'a', 'b']);
    expect(p.input.value).toBe('c');
    expect(p.get()).toEqual(['tools', 'a', 'b', 'c']); // "c" was never confirmed, and is still picked
  });

  it('text typed but not confirmed counts as picked, for tags and for a single project', () => {
    const p = make();
    type(p.input, 'half');
    expect(p.get()).toEqual(['half']);
    const one = make({ kind: 'projects', multi: false });
    type(one.input, 'Shed');
    expect(one.get()).toEqual(['Shed']);
  });

  it('Backspace on an empty box removes the last chip; the chip button removes its own', () => {
    const p = make({ value: ['a', 'b', 'c'] });
    p.input.focus();
    press(p.input, 'Backspace');
    expect(chips(p)).toEqual(['a', 'b']);
    (p.el.querySelector('.chip-x') as HTMLButtonElement).click();
    expect(chips(p)).toEqual(['b']);
    type(p.input, 'x');
    press(p.input, 'Backspace');
    expect(chips(p)).toEqual(['b']); // there is text: Backspace edits it
  });

  it('Escape closes the menu first and passes on only when it is closed; Tab is not taken', () => {
    const p = make();
    const outer = vi.fn();
    document.addEventListener('keydown', outer);
    p.input.focus();
    expect(press(p.input, 'Escape').defaultPrevented).toBe(true);
    expect(menu(p).hidden).toBe(true);
    expect(outer).not.toHaveBeenCalled();
    press(p.input, 'Escape');
    expect(outer).toHaveBeenCalledTimes(1);
    expect(press(p.input, 'Tab').defaultPrevented).toBe(false);
    document.removeEventListener('keydown', outer);
  });

  it('the Enter that ends an IME composition does not pick (Thai, Chinese, Japanese)', () => {
    const p = make();
    type(p.input, 'เก้าอี้');
    p.input.dispatchEvent(new Event('compositionstart'));
    expect(press(p.input, 'Enter', { isComposing: true }).defaultPrevented).toBe(false);
    expect(press(p.input, 'Enter', { keyCode: 229 }).defaultPrevented).toBe(false);
    press(p.input, ',', { isComposing: true });
    expect(chips(p)).toEqual([]);
    p.input.dispatchEvent(new Event('compositionend'));
    press(p.input, 'Enter');
    expect(chips(p)).toEqual(['เก้าอี้']);
  });

  it('"Desk" and "desk" are one choice, and the spelling in use wins', () => {
    const p = make();
    type(p.input, 'desk');
    expect(optionsOf(p)).toEqual(['Desk']); // no "Create desk"
    press(p.input, 'Enter');
    expect(chips(p)).toEqual(['Desk']);
    type(p.input, 'DESK');
    press(p.input, 'Enter');
    expect(chips(p)).toEqual(['Desk']); // not twice
    type(p.input, 'kitchen, GARAGE');
    expect(p.get()).toEqual(['Desk', 'kitchen', 'garage']);
  });

  it('a filter picks among existing names only: no Create, and text that matches nothing is not a pick', () => {
    const p = make({ multi: false, create: false });
    type(p.input, 'nothing here');
    expect(optionsOf(p)).toEqual(['No match']);
    press(p.input, 'Enter');
    expect(p.get()).toEqual([]);
    type(p.input, 'KITCHEN');
    press(p.input, 'Enter');
    expect(p.get()).toEqual(['kitchen']);
    expect(menu(p).hidden).toBe(true); // one choice made: the menu closes
  });

  it('clicking an option keeps the focus in the field and picks', () => {
    const p = make();
    p.input.focus();
    const opt = menu(p).querySelectorAll<HTMLElement>('[role=option]')[2]!;
    expect(opt.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))).toBe(false); // default prevented: no blur
    opt.click();
    expect(chips(p)).toEqual(['kitchen']);
    expect(document.activeElement).toBe(p.input);
  });

  it('names are text, never HTML; long names are shortened on screen with the whole name in the title', () => {
    const evil = '<img src=x onerror=alert(1)>' + 'x'.repeat(60);
    const p = make({ value: [evil] });
    expect(p.el.querySelector('img')).toBeNull();
    const c = p.el.querySelector<HTMLElement>('.chip')!;
    expect(c.textContent).toBe(evil + '×');
    expect(c.title).toBe(evil);
    names = [evil];
    const q2 = make();
    q2.input.focus();
    expect(menu(q2).querySelector('img')).toBeNull();
    expect(menu(q2).querySelector('.chip')!.getAttribute('title')).toBe(evil);
  });

  it('set() and refresh() leave typed text and an open menu alone', () => {
    const p = make({ value: ['a'] });
    type(p.input, 'ty');
    const ul = menu(p);
    p.set(['a']);
    names = ['Desk', 'type', 'typo'];
    p.refresh();
    expect(menu(p)).toBe(ul);
    expect(menu(p).hidden).toBe(false);
    expect(p.input.value).toBe('ty');
    expect(optionsOf(p).slice(0, 2)).toEqual(['type', 'typo']);
    expect(document.activeElement).toBe(p.input);
  });
});

describe('colours', () => {
  beforeEach(() => { fakeBrowser.reset(); followColors(MAIN); });
  it('a name always gets the same colour, whatever its case, and never a grey', () => {
    expect(colorOf('tags', 'Desk')).toBe(colorOf('tags', ' desk '));
    const used = new Set(['a', 'b', 'c', 'desk', 'kitchen', 'ที่นอน', '家具', 'x1', 'x2', 'x3', 'x4', 'x5'].map((n) => colorOf('tags', n)));
    expect([used.has('default'), used.has('gray')]).toEqual([false, false]);
    expect(used.size).toBeGreaterThan(3);
  });
  it('Notion\'s colour wins when connected, and chips follow a change without being rebuilt', async () => {
    const p = picker({ kind: 'tags', multi: true, create: true, label: 'x', testid: 'x', options: () => [], value: ['Desk'] });
    document.body.replaceChildren(p.el);
    const chip = p.el.querySelector('.chip')!;
    const own = colorOf('tags', 'desk');
    await setNotionColors(MAIN, { tags: { desk: own === 'pink' ? 'blue' : 'pink' }, projects: {} });
    await until(() => !chip.classList.contains('c-' + own));
    expect(chip.classList.contains('c-' + (own === 'pink' ? 'blue' : 'pink'))).toBe(true);
    expect(p.el.querySelector('.chip')).toBe(chip);
    await setNotionColors(MAIN, null);
    await until(() => chip.classList.contains('c-' + own));
  });
  it('every colour can be read at 4.5:1 on every line, chip and menu, and is not the red of delete or the yellow of a lower price', () => {
    const css = readFileSync('src/ui/picker.css', 'utf8');
    const [light, dark] = css.split('@media (prefers-color-scheme: dark)') as [string, string];
    for (const [mode, text, on] of [['light', light, tokens.light], ['dark', dark, tokens.dark]] as const) {
      const found = [...text.matchAll(/\.c-(\w+) \{ --tag: (#\w{6}); \}/g)];
      expect(found.map((m) => m[1]), mode).toEqual([...COLORS]);
      for (const [, name, tag] of found) {
        // row: a line. shelf: bought or dropped. steel: ticked, and chips. label: menus.
        for (const under of ['row', 'shelf', 'steel', 'label']) expect(ratio(tag!, on[under]!), `${mode} ${name} on ${under}`).toBeGreaterThanOrEqual(4.5);
        for (const other of ['red', 'low']) expect(apart(tag!, on[other]!), `${mode} ${name} and ${other}`).toBeGreaterThan(8);
      }
    }
  });
});

describe('names in use', () => {
  it('one choice per spelling-insensitive name, the most used spelling shown, items not rewritten', () => {
    const items = [mk('a', { tags: ['desk'], project: 'Shed' }), mk('b', { tags: ['Desk', 'x'] }), mk('c', { tags: ['Desk'], project: 'shed' })];
    expect(facets(items).tags).toEqual(['Desk', 'x']);
    expect(facets(items).projects).toEqual(['Shed']);
    expect(items[0]!.tags).toEqual(['desk']);
    expect(filterItems(items, { ...emptyFilters(), tag: 'Desk' })).toHaveLength(3); // matched, not rewritten
    expect(filterItems(items, { ...emptyFilters(), project: 'Shed' })).toHaveLength(2);
  });
  it('bulk add does not duplicate by case, bulk remove takes every spelling', () => {
    expect(withTag(mk('a', { tags: ['Desk'] }), 'desk', true).tags).toEqual(['Desk']);
    expect(withTag(mk('a', { tags: ['Desk', 'x'] }), 'desk', false).tags).toEqual(['x']);
  });
});

describe('inside the list', () => {
  let root: HTMLElement;
  const q = (id: string, at: ParentNode = root) => at.querySelector<HTMLInputElement>(`[data-testid="${id}"]`)!;
  const rows = () => [...root.querySelectorAll<HTMLElement>('[data-testid="row"]')];
  beforeEach(async () => {
    fakeBrowser.reset();
    await db.items.clear();
    root = document.createElement('div');
    document.body.replaceChildren(root);
    await db.items.bulkPut([mk('a', { tags: ['Desk'], project: 'Shed' }), mk('b', { tags: ['desk', 'x'] })]);
    mountApp(root, { compact: false, list: MAIN });
    await until(() => rows().length === 2);
  });

  it('rows show coloured chips for the project and the tags, as text', async () => {
    const a = rows().find((r) => r.dataset.id === 'a')!;
    expect([...a.querySelectorAll('.chip')].map((c) => c.textContent)).toEqual(['Shed', 'Desk']);
    expect(a.querySelector('.chip.c-' + colorOf('projects', 'Shed'))).not.toBeNull();
  });

  it('an open menu, typed text and focus in the editor survive a change of the list', async () => {
    rows().find((r) => r.dataset.id === 'a')!.querySelector<HTMLElement>('[data-testid=row-name]')!.click();
    const tags = q('edit-tags');
    tags.focus();
    type(tags, 'half');
    const ul = tags.closest('.pk')!.querySelector('.pk-menu') as HTMLElement;
    expect(ul.hidden).toBe(false);
    await db.items.put(mk('c'));
    await until(() => rows().length === 3);
    expect(q('edit-tags')).toBe(tags);
    expect(tags.value).toBe('half');
    expect(document.activeElement).toBe(tags);
    expect(ul.hidden).toBe(false);
    expect(ul.isConnected).toBe(true);
  });

  it('editing: a typed tag counts on Save, in the spelling in use', async () => {
    rows().find((r) => r.dataset.id === 'b')!.querySelector<HTMLElement>('[data-testid=row-name]')!.click();
    type(q('edit-tags'), 'DESK, brand');
    type(q('edit-project'), 'shed');
    q('edit-save').click();
    await until(async () => (await db.items.get('b'))!.tags.includes('brand'));
    expect(await db.items.get('b')).toMatchObject({ tags: ['desk', 'x', 'brand'], project: 'Shed' });
  });

  it('the tag filter picks among tags in use, matches mixed spelling, and clears with a Backspace', async () => {
    const f = q('filter-tag');
    f.focus();
    expect([...f.closest('.pk')!.querySelectorAll('[role=option]')].map((o) => o.textContent)).toEqual(['Desk', 'x']);
    type(f, 'x');
    press(f, 'Enter');
    expect(rows()).toHaveLength(1);
    press(f, 'Backspace');
    expect(rows()).toHaveLength(2);
    type(f, 'desk');
    press(f, 'Enter');
    expect(rows()).toHaveLength(2); // a: "Desk", b: "desk"
  });

  it('bulk tagging: the menu offers the tags in use, and "desk" does not add a second "Desk"', async () => {
    (rows()[0]!.querySelector('[data-testid=row-check]') as HTMLInputElement).click();
    (rows()[1]!.querySelector('[data-testid=row-check]') as HTMLInputElement).click();
    const t = q('bulk-tag');
    type(t, 'DESK, new');
    q('bulk-add-tag').click();
    await until(async () => (await db.items.get('a'))!.tags.includes('new'));
    expect((await db.items.get('a'))!.tags).toEqual(['Desk', 'new']);
    expect((await db.items.get('b'))!.tags).toEqual(['desk', 'x', 'new']);
    q('bulk-remove-tag'); // still there
  });

  it('the Notion colour of an option reaches the rows', async () => {
    const want = colorOf('tags', 'x') === 'pink' ? 'blue' : 'pink';
    await browser.storage.local.set({ [colorsKey(MAIN)]: { tags: { x: want }, projects: {} } });
    await until(() => root.querySelector('.chip[data-name=x]')?.classList.contains('c-' + want));
  });
});
