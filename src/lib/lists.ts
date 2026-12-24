/** Several separate lists. Each has its own local database, connection, send queue and colours, so that nothing of one can reach another's Notion. */

declare const brand: unique symbol;
/** Not a plain text, so that the compiler refuses a Notion id or a name in its place. */
export type ListId = string & { readonly [brand]: 'list' };
/** The first list. It keeps the database and storage entries of the time when there was only one, so 1.6.1 still finds them. */
export const MAIN = 'main' as ListId;

/** White text on each has at least 4.5:1. No yellow and no red: they mean a lower price, and delete or an error. In the order they are given out. */
export const LIST_COLORS = { blue: '#1a5fb4', purple: '#7b3fa0', green: '#13705a', brown: '#8a4b12', teal: '#0d6a80', slate: '#4f5b66' } as const;
export type ListColor = keyof typeof LIST_COLORS;

/** All that is kept about a list besides its content. Never a key. */
export interface List { id: ListId; name: string; color: ListColor }

/** The storage entry of a list. The first one has the name from before there were several. */
export const listKey = (base: string, list: ListId) => (list === MAIN ? base : base + ':' + list);
/** Its database in the browser. */
export const localName = (list: ListId) => (list === MAIN ? 'opencart' : 'opencart-' + list);

/** browser.storage.local keys. Watch them with browser.storage.onChanged. */
export const LISTS_KEY = 'lists', CURRENT_KEY = 'currentList';
/** Ids of lists that were removed. They stay here for good: whatever is found of one of them later is deleted too, and only of those. */
export const REMOVED_KEY = 'removedLists';
const NAME_MAX = 60;

const isColor = (c: unknown): c is ListColor => typeof c === 'string' && Object.hasOwn(LIST_COLORS, c);
const read = (stored: unknown): List[] => (Array.isArray(stored) ? stored : []).filter((l) => typeof l?.id === 'string' && l.id && typeof l.name === 'string')
  .map((l) => ({ id: l.id, name: l.name, color: isColor(l.color) ? l.color : 'blue' }));

/** The first list is always there, and first. As long as nothing else is stored it is named after its Notion database. */
export async function getLists(): Promise<List[]> {
  const got = await browser.storage.local.get([LISTS_KEY, 'notion']);
  const lists = read(got[LISTS_KEY]), first = lists.find((l) => l.id === MAIN);
  const name = String((got.notion as { databaseName?: string } | undefined)?.databaseName ?? '').trim();
  return [first ?? { id: MAIN, name: name || 'My list', color: 'blue' }, ...lists.filter((l) => l !== first)];
}
export const getList = async (id: ListId): Promise<List | undefined> => (await getLists()).find((l) => l.id === id);
export const GONE = 'This list is no longer on this computer.';
/** Refuses a list that is gone, or its database would be made again. */
export async function known(id: ListId): Promise<ListId> {
  if (id !== MAIN && !(await getList(id))) throw new Error(GONE);
  return id;
}

// Extension storage has no atomic update, and two pages can change the lists at once.
const turns = new Map<string, Promise<unknown>>();
/** One after the other, in every page and the worker. 'items': whoever puts items on a list, so that none is put on one that is being removed.
 *  Whoever needs several takes them in this order: items, connect, lists. */
export function locked<T>(name: string, fn: () => Promise<T>): Promise<T> {
  if (globalThis.navigator?.locks) return navigator.locks.request('opencart-' + name, fn) as Promise<T>;
  const run = (turns.get(name) ?? Promise.resolve()).then(fn); // tests
  turns.set(name, run.catch(() => {}));
  return run;
}

function checkName(raw: string, lists: List[], self?: ListId): string {
  const name = raw.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX).trim();
  if (!name) throw new Error('Type a name for the list.');
  if (lists.some((l) => l.id !== self && l.name.toLowerCase() === name.toLowerCase())) throw new Error(`There is already a list called "${name}".`);
  return name;
}

/** A new, empty list, not connected. Without a colour it gets the one used least. */
export const addList = (name: string, color?: ListColor): Promise<List> => locked('lists', async () => {
  const lists = await getLists(), used = (c: ListColor) => lists.filter((l) => l.color === c).length;
  const list: List = {
    id: crypto.randomUUID().slice(0, 8) as ListId,
    name: checkName(name, lists),
    color: color ?? (Object.keys(LIST_COLORS) as ListColor[]).reduce((a, b) => (used(b) < used(a) ? b : a)),
  };
  if (lists.some((l) => l.id === list.id) || (await removedLists()).includes(list.id)) throw new Error('Try again.');
  await browser.storage.local.set({ [LISTS_KEY]: [...lists, list] });
  return list;
});

export const changeList = (id: ListId, change: { name?: string; color?: ListColor }): Promise<List> => locked('lists', async () => {
  const lists = await getLists(), old = lists.find((l) => l.id === id);
  if (!old) throw new Error(GONE);
  const list: List = { ...old, ...(change.color && { color: change.color }), ...(change.name !== undefined && { name: checkName(change.name, lists, id) }) };
  await browser.storage.local.set({ [LISTS_KEY]: lists.map((l) => (l === old ? list : l)) });
  return list;
});

export async function removedLists(): Promise<ListId[]> {
  const got = (await browser.storage.local.get(REMOVED_KEY))[REMOVED_KEY];
  return Array.isArray(got) ? got.filter((id) => typeof id === 'string' && id && id !== MAIN) : [];
}
/** From here on every page and the worker refuse this list. In one write, so that it is never half gone. What it leaves behind is for the worker to delete. */
export const forgetList = (id: ListId): Promise<void> => locked('lists', async () => {
  if (id === MAIN) throw new Error('The first list cannot be removed.');
  const lists = await getLists(), current = (await browser.storage.local.get(CURRENT_KEY))[CURRENT_KEY];
  if (!lists.some((l) => l.id === id)) throw new Error(GONE);
  await browser.storage.local.set({ [LISTS_KEY]: lists.filter((l) => l.id !== id), [REMOVED_KEY]: [...(await removedLists()), id], ...(current === id && { [CURRENT_KEY]: MAIN }) });
});

/** The list used last. The first one when that is gone. */
export async function currentList(): Promise<ListId> {
  const id = (await browser.storage.local.get(CURRENT_KEY))[CURRENT_KEY];
  return (await getLists()).find((l) => l.id === id)?.id ?? MAIN;
}
export async function setCurrentList(id: ListId): Promise<void> {
  await browser.storage.local.set({ [CURRENT_KEY]: await known(id) });
}
