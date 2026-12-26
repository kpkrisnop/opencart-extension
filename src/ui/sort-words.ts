import { effect, type Done, type Purchase, type Suggestion, type Undone } from '../lib/purchases';
import type { Item, Status } from '../lib/schema';
import { variantText } from '../lib/variants';
import { day, money, siteName, STATUS_LABEL } from './logic';

// What the To sort page says. No DOM here, so it can be tested alone.

const stay = (n: number) => (n === 1 ? 'stays' : 'stay');
const round = (n: number) => +n.toFixed(3);

/** What confirming does with a line, before the click. line: as it is when this purchase has its turn. null: a separate purchase. */
export function resultText(line: Pick<Item, 'status' | 'qty'> | null, qty: number): string {
  if (!line) return `${qty} Bought, as a line of its own`;
  const is = STATUS_LABEL[line.status], how = effect(line as Item, qty), rest = round(line.qty - qty);
  if (how === 'added') return 'Already Bought. Only the order number is added.';
  if (how === 'split') return `${qty} Bought, ${rest} ${stay(rest)} ${is}`;
  return line.qty === qty ? `${qty} Bought, none left ${is}` : `${qty} Bought. Your list had ${line.qty} ${is}.`;
}

/** The price before and after, when confirming changes it. */
export function newPrice(line: Item | null, p: Pick<Purchase, 'price' | 'currency'>): [string, string] | null {
  if (!line || line.status === 'bought' || p.price === null || (p.price === line.price && (p.currency ?? line.currency) === line.currency)) return null;
  return [line.price === null ? 'No price' : money(line.price, line.currency), money(p.price, p.currency ?? line.currency)];
}

/** A line in one sentence, for the button that chooses it. */
export const lineText = (it: Item) => [it.name, variantText(it.variants), it.price === null ? 'No price' : money(it.price, it.currency), it.project, ...it.tags, `${it.qty} ${STATUS_LABEL[it.status]}`].filter(Boolean).join(', ');

/** Why a line is suggested. */
export function reasonText({ line, reason }: Suggestion): string {
  switch (reason) {
    case 'same-in-cart': case 'same-want': return 'Same product and choice';
    case 'same-bought': return 'Same product and choice, already Bought, no order known';
    case 'same-dropped': return 'Same product and choice, but you dropped it';
    case 'no-choice': return line.variants.length ? `Same product. Your list says ${variantText(line.variants)}, the order names no choice` : 'Same product, but no choice on your list';
    case 'other-choice': return `Same product, other choice: ${variantText(line.variants)}`;
    case 'looks-alike': return 'The name looks the same, so check it';
  }
}
export const NEWER = 'Added to your list after this order arrived';

/** The purchase, under its name. */
export const aboutText = (p: Purchase) => [siteName(p.site), p.seller !== siteName(p.site) && p.seller].filter(Boolean).join(' · ');
export const orderText = (p: Purchase) => ['Order ' + p.orderId, p.orderStatus, p.orderSeen && 'last update ' + day(p.orderSeen).replaceAll(' ', '\u00a0')].filter(Boolean).join(' · ');

/** left: what no part has yet. null: a part has no quantity. '': it adds up. */
export const leftText = (left: number | null) => (left === null ? 'Fill in how many for each part.' : left > 0 ? `${round(left)} left. Where ${left === 1 ? 'does it' : 'do they'} go?` : left < 0 ? `${round(-left)} too many. Make a part smaller.` : '');

const was = (d: { was: { status: Status; qty: number } }) => `${d.was.qty} ${STATUS_LABEL[d.was.status]}`;
/** What was done, in the section Sorted. */
export const doneText = (done: Done[] = []) => done.map((d) => (d.how === 'new' ? `${d.qty} as a line of its own` : d.how === 'added' ? `${d.qty} noted on a line that was Bought already`
  : d.how === 'split' ? `${d.qty} taken from a line with ${was(d)}` : `${d.qty} Bought. Before: ${was(d)}`)).join('. ');

/** After an import: purchases that waited, and whose Bought line it brought back. */
export const backText = (n: number) => `${n} ${n === 1 ? 'purchase' : 'purchases'} left To sort: ${n === 1 ? 'its Bought line is' : 'their Bought lines are'} back.`;

/** Undo did nothing for n purchases, because a line of each is on another list now. on: the names of those lists. */
export const awayText = (n: number, on: string[]) => `${n === 1 ? 'Its line is' : 'Their lines are'} on ${on.join(' and ')} now. Move ${n === 1 ? 'it' : 'them'} back to this list, then click Undo under Sorted.`;

/** What Undo could not take back. '': it took back everything. */
export const undoneText = ({ gone, kept }: Pick<Undone, 'gone' | 'kept'>) => [
  gone && 'The Bought line was not found, so nothing was changed there. If someone moved it to another list, it still counts: look there before you sort this again.',
  kept && 'The line was changed since, so it stays as it is. Only the order number was taken off.'].filter(Boolean).join(' ');
