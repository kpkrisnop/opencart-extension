import { choiceKey } from './choices';
import { combine, isOpen, joinNotes, joinTags, mergeItem } from './merge';
import type { Item } from './schema';

// What saving a product means for the lines that are open already. Nothing is written here: saveItems in db.ts does that, and only what was shown.

/** add: quantities summed. replace: the new quantity. update: the number In cart becomes that of the cart. separate: a line of its own. */
export type Kind = 'add' | 'replace' | 'update' | 'separate';
/** One line before and after. was null: a new line. now null: the line goes, because its pieces and its notes are on another one. */
export interface Change { was: Item | null; now: Item | null }
export interface Option {
  id: string;
  kind: Kind;
  /** The line it is about. null: a new one. */
  line: Item | null;
  /** All it does, the line that is saved first. */
  changes: Change[];
}
/** An answer names what it was given to. When the list or the page is different by then, it does not count. */
export type Answers = Record<string, { option: string; seen: string }>;
export interface Duplicate {
  /** For the answer. */
  key: string;
  productKey: string;
  /** What would be saved; cart rows of the same choice are already summed. */
  fresh: Item;
  /** The open lines it is about. */
  lines: Item[];
  /** The answers that make sense, each with its result. */
  options: Option[];
  seen: string;
  /** There was an answer, but the list has changed since. */
  again: boolean;
}
/** same: as many are In cart already, so nothing changes. unused: a project, tags or notes of this save that those lines do not have. */
export type Plan = { make: Item } | { same: Item[]; unused: boolean } | { ask: Pick<Duplicate, 'lines' | 'options'> };

const round = (n: number) => +n.toFixed(3);
/** '' without a project. In one status there is one line for each project, whatever its tags. */
export const projectKey = (it: Item) => choiceKey(it.project ?? '');
const sameProject = (a: Item, b: Item) => projectKey(a) === projectKey(b);
/** A save without a project can mean a line in any. */
const fits = (line: Item, fresh: Item) => !projectKey(fresh) || sameProject(line, fresh);

/** Without any id it can be any product of the shop, so it is never the same as another one. */
export const known = (it: Item) => it.productId !== 'unknown';

/** Rows of one save for the same product and project are one line. The quantities of a cart are added. */
export function sumRows(items: Item[]): Item[] {
  const out: Item[] = [];
  for (const it of items) {
    const at = known(it) ? out.findIndex((x) => x.productKey === it.productKey && x.status === it.status && sameProject(x, it)) : -1;
    if (at < 0) out.push(it);
    else out[at] = mergeItem(out[at]!, { ...it, project: null }, it.capturedFrom === 'cart' ? 'add' : 'replace');
  }
  return out;
}

/** The line after the save. It gets the tags of the save too, and keeps its project, or it could become a second line in that one. */
const onto = (line: Item, fresh: Item, qty: number): Item => ({ ...mergeItem(line, { ...fresh, project: null }, 'replace'), qty: round(qty), ...(fresh.status === 'in-cart' && { status: 'in-cart' }) });

/** lines: all lines of this product and choice. Only open ones count: Bought and Dropped are decided. */
export function planSave(fresh: Item, lines: Item[]): Plan {
  const open = lines.filter(isOpen).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), want = open.filter((l) => l.status === 'want');
  const inCart = open.filter((l) => l.status === 'in-cart');
  return fresh.capturedFrom === 'cart' ? planCart(fresh, want, inCart) : fresh.status === 'in-cart' ? planPut(fresh, want, inCart) : planItem(fresh, want);
}

function planItem(fresh: Item, want: Item[]): Plan {
  const here = want.filter((l) => sameProject(l, fresh)), lines = here.length ? here : want.filter((l) => fits(l, fresh));
  if (!lines.length) return { make: fresh };
  const to = (kind: Kind, line: Item, qty: number): Option => ({ id: kind + ':' + line.id, kind, line, changes: [{ was: line, now: onto(line, fresh, qty) }] });
  return { ask: { lines, options: [...lines.flatMap((l) => [to('add', l, l.qty + fresh.qty), to('replace', l, fresh.qty)]), ...(here.length ? [] : [separate(fresh)])] } };
}
/** "Save as In cart" on a product page. The quantity is what was just put in the cart, not all that is in it. */
function planPut(fresh: Item, want: Item[], inCart: Item[]): Plan {
  const from = want.filter((l) => fits(l, fresh)), there = inCart.filter((l) => fits(l, fresh));
  const options = routes(from, there).flatMap(({ to, w }): Option[] => {
    const option = (kind: Kind, line: Item, changes: Change[]): Option => ({ id: [kind, line.id, ...changes.flatMap((c) => (c.was && c.was !== line ? c.was.id : []))].join(':'), kind, line, changes });
    if (!to) return [option('update', w!, moved(fresh, fresh.qty, to, w))];
    const more = round(fresh.qty - to.qty);
    return [option('add', to, moved(fresh, fresh.qty, to, w)), option('replace', to, more > 0 ? moved(fresh, more, to, w) : [{ was: to, now: onto(to, fresh, fresh.qty) }])];
  }).filter((o, i, all) => all.findIndex((x) => x.id === o.id) === i); // a lower number is the same answer, whatever is in Want
  if (!options.length) return { make: fresh };
  return { ask: { lines: [...there, ...from], options: [...options, ...(there.some((c) => sameProject(c, fresh)) ? [] : [separate(fresh)])] } };
}
const separate = (it: Item): Option => ({ id: 'separate', kind: 'separate', line: null, changes: [{ was: null, now: it }] });

/** The number in the cart is the number In cart, so only the difference counts. */
function planCart(fresh: Item, want: Item[], inCart: Item[]): Plan {
  const now = fresh.capturedAt, more = round(fresh.qty - inCart.reduce((n, l) => n + l.qty, 0));
  const update = (line: Item, ...changes: Change[]): Option => ({ id: ['update', ...changes.flatMap((c) => c.was?.id ?? [])].join(':'), kind: 'update', line, changes });

  if (!more) {
    const [line] = inCart as [Item];
    /** What the save would add: another price, a new tag or a typed note. */
    const news = (l: Item) => { const next = onto(l, fresh, l.qty); return { next, own: next.notes !== l.notes || next.tags.length > l.tags.length, price: next.price !== l.price || next.currency !== l.currency }; };
    const { next, own, price } = news(line);
    if (inCart.length === 1 && fits(line, fresh) && (own || price)) return { ask: { lines: inCart, options: [update(line, { was: line, now: next })] } };
    return { same: inCart, unused: inCart.some((l) => !fits(l, fresh) || news(l).own) };
  }

  if (more < 0) {
    /** Fewer on this line. What it does not have is taken from the next ones. A line without any left is Dropped: nothing goes back to Want by itself. */
    const lower = (first: Item) => {
      let less = -more;
      const changes: Change[] = [];
      for (const l of [first, ...inCart.filter((x) => x !== first)]) {
        if (!less) break;
        const left = round(l.qty - less);
        less = Math.max(0, -left);
        changes.push({ was: l, now: left > 0 ? { ...(l === first ? onto(l, fresh, left) : { ...l, updatedAt: now }), qty: left } : { ...l, status: 'dropped', updatedAt: now } });
      }
      return update(first, ...changes);
    };
    return { ask: { lines: inCart, options: inCart.map(lower) } };
  }

  const from = want.filter((w) => fits(w, fresh) || inCart.some((c) => sameProject(c, w)));
  const options = routes(from, inCart).map(({ to, w }) => update(to ?? w!, ...moved(fresh, more, to, w)));
  if (!options.length) return { make: fresh };
  return { ask: { lines: [...inCart, ...from], options: [...options, ...(inCart.some((c) => sameProject(c, fresh)) ? [] : [separate({ ...fresh, qty: more })])] } };
}

/** Where pieces can go: on a line In cart, from Want of the same project if there is any. Without a line In cart there, the ones from Want get one. */
const routes = (want: Item[], inCart: Item[]): { to?: Item; w?: Item }[] => [
  ...inCart.flatMap((to) => { const from = want.filter((w) => sameProject(w, to)); return from.length ? from.map((w) => ({ to, w })) : [{ to }]; }),
  ...want.filter((w) => !inCart.some((c) => sameProject(c, w))).map((w) => ({ w }))];

/** So many more In cart, as far as there are any taken from w. The line In cart comes first. */
function moved(fresh: Item, more: number, to: Item | undefined, w: Item | undefined): Change[] {
  const now = fresh.capturedAt;
  if (!w) return [{ was: to!, now: onto(to!, fresh, to!.qty + more) }];
  const left = round(w.qty - more), rest: Change = { was: w, now: left > 0 ? { ...w, qty: left, updatedAt: now } : null };
  if (to) {
    const next = onto(to, fresh, to.qty + more), both = { ...next, tags: joinTags(...next.tags, ...w.tags) };
    return [{ was: to, now: rest.now ? both : combine({ ...both, notes: joinNotes(both.notes, w.notes) }, w, false, now) }, rest];
  }
  const next = onto(w, fresh, more);
  if (!rest.now) return [{ was: w, now: next }];
  const { orders, ...part } = next; // the orders stay with the line that has them
  return [{ was: null, now: { ...part, id: fresh.id } }, rest];
}

/** What the answers were about: the lines as a person sees them, and what the page has. */
export const seenText = (fresh: Item, lines: Item[]) => JSON.stringify([fresh, ...lines.filter(isOpen).sort((a, b) => a.id.localeCompare(b.id))]
  .map((l, i) => [i && l.id, i && l.status, l.name, l.variants, l.qty, l.price, l.currency, l.project, l.tags, !i && [l.capturedFrom, l.status, l.notes]]));
