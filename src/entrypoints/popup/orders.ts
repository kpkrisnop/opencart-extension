import type { Extracted } from '@/lib/extracted';
import { canSortAgain, type Found } from '@/lib/purchases';
import { doneText, undoneText } from '@/ui/sort-words';

/** What the popup says and keeps about the rows of a page of orders. No DOM here, so it can be tested alone. */

/** One name for each row, the same after the page has loaded more orders. By the product's name and not its id: a read can come without ids. */
export function rowKeys(rows: Extracted[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((e) => {
    const key = JSON.stringify([e.orderId ?? null, e.name, e.variants]), n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return key + '#' + n;
  });
}

/** What is said above the rows. fresh: those that are not recorded yet. */
export function ordersNote(all: Extracted[], fresh: Extracted[], leftOut: number): string {
  const unsure = fresh.filter((e) => !e.productId).length;
  return [!all.length && !leftOut ? 'No orders were found on this page. If there are some, report a problem.' : '',
    unsure === 1 ? 'OpenCart could not confirm which product this is. You can still record it and choose the line yourself.'
      : unsure ? `OpenCart could not confirm which products ${unsure === fresh.length ? 'these' : `${unsure} of these`} are. You can still record them and choose the lines yourself.` : '',
    fresh.some((e) => !e.name || e.price === null) ? 'Some rows have no name or price.' : ''].filter(Boolean).join(' ');
}

/** After recording. on: the name of the list, when there are several. */
export const recordedText = ({ recorded, already, toSort }: { recorded: number; already: number; toSort: number }, on?: string) =>
  `Recorded ${recorded}${on === undefined ? '' : ' on ' + on}.${already ? ` ${already} ${already === 1 ? 'was' : 'were'} recorded already.` : ''} ${toSort} to sort.`;

/** Under a recorded row: what became of it. name: the name of a list, when there are several. shown: the list that the popup shows. */
export function stateText(found: Found, shown: string, name?: (list: string) => string | undefined): string {
  const { list, purchase: p, gone, moved } = found, at = name && list !== shown ? `On ${name(list)}. ` : '';
  if (!p) return at + 'On your list already, with this order number.';
  if (p.state !== 'sorted') return at + (p.state === 'to-sort' ? 'Waiting in To sort.' : 'Ignored.');
  const all = p.done?.length ?? 0, there = moved.map((l) => name?.(l)).filter(Boolean).join(' and ');
  // Another computer can have moved it to a list that is not on this one, and then nothing here tells of it.
  const look = gone && canSortAgain(found) ? ` If someone moved ${gone > 1 ? 'them' : 'it'} to another list, ${gone > 1 ? 'they still count' : 'it still counts'}: look there before you click Sort again.` : '';
  if (gone && gone === all) return `${at}${all > 1 ? 'Its lines were' : 'Its line was'} not found.${look}`;
  const rest = all - gone > 1 ? 'the others' : 'the other one';
  if (gone) return `${at}${gone} of its ${all} lines ${gone > 1 ? 'were' : 'was'} not found.${canSortAgain(found) ? `${look} Sort again also undoes ${rest}.` : ` Look for ${rest} on ${there}.`}`;
  return `${at}Sorted: ${doneText(p.done)}.${there ? ` Now on ${there}.` : ''}`;
}

/** After "Sort again". on: the name of the list, when there are several. */
export const againText = (kept: number, on?: string) => `It is to sort again${on === undefined ? '' : ' on ' + on}.${kept ? ' ' + undoneText({ gone: 0, kept }) : ''}`;

/** For the button: enough of a name to find the row. */
export const short = (name: string | null) => { const all = [...(name ?? 'this row')]; return all.length > 17 ? all.slice(0, 16).join('').trim() + '…' : all.join(''); };
