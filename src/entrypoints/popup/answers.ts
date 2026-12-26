import { choiceKey } from '@/lib/choices';
import type { SaveResult } from '@/lib/db';
import type { Duplicate, Option } from '@/lib/save-plan';
import type { Item } from '@/lib/schema';
import { variantText } from '@/lib/variants';
import { STATUS_LABEL } from '@/ui/logic';
import { newPrice } from '@/ui/sort-words';

/** What the popup says about products that are on the list already. No DOM here, so it can be tested alone. */

const where = (l: Item) => [l.project ?? 'no project', ...l.tags].join(', ');
const fromCart = (d: Duplicate) => d.fresh.capturedFrom === 'cart';

/** The line on the list and the page, one text for each paragraph. */
export function aboutTexts(d: Duplicate): string[] {
  const page = `This ${fromCart(d) ? 'cart' : 'page'}: ${d.fresh.qty}.`;
  const lines = d.lines.map((l) => `On the list: ${l.qty} · ${[l.project ?? 'no project', ...l.tags, STATUS_LABEL[l.status]].join(' · ')}`);
  const variants = variantText(d.lines[0]!.variants);
  return lines.length === 1 ? [`${variants ? variants + ' · ' : ''}${lines[0]}. ${page}`] : [...(variants ? [variants] : []), ...lines, page];
}

/** What an answer gives, before the click: every quantity, status, tag and price that it changes. */
export function answerText(o: Option, d: Duplicate): string {
  const { was, now } = o.changes[0]!, qty = now!.qty, base = was ?? o.line;
  if (o.kind === 'separate') return `New line: ${qty}${fromCart(d) ? `${d.lines.some((l) => l.status === 'in-cart') ? ' more' : ''} In cart` : d.fresh.status === 'in-cart' ? ' In cart' : ''}`;
  const costs = newPrice(base, d.fresh), price = costs ? `. Price ${costs.join(' → ')}` : '';
  // A cart can name a project that this line does not have. The line keeps its own.
  const own = now!.project, asked = d.fresh.project, kept = asked && choiceKey(own ?? '') !== choiceKey(asked) ? (own ? `. The project stays ${own}` : '. It stays without a project') : '';
  const tags = now!.tags.filter((t) => !base!.tags.some((x) => choiceKey(x) === choiceKey(t)));
  const extra = (tags.length ? `, adds the tag${tags.length > 1 ? 's' : ''} ${tags.join(', ')}` : '') + price + kept;
  /** Lines that look the same are told apart by what they have. */
  const name = (l: Item) => where(l) + (d.lines.filter((x) => x.status === l.status && where(x) === where(l)).length > 1 ? ` (${l.qty} ${STATUS_LABEL[l.status]})` : '');
  const several = new Set(d.options.flatMap((x) => x.line?.id ?? [])).size > 1, line = several ? ` ${name(o.line!)}` : '';

  /** What is left in Want, when pieces come from there. */
  let rest = '';
  const from = o.changes.find((c) => c.was?.status === 'want');
  if (from && now!.status === 'in-cart') {
    const left = from.now?.status === 'want' ? from.now.qty : 0;
    // With several lines in Want it says which one is meant, unless that is the one the answer is named after.
    const which = d.lines.filter((l) => l.status === 'want').length > 1 ? (o.line === from.was ? ' of this line' : ` of ${name(from.was!)}`) : '';
    rest = `, ${left ? `${left}${which} ${left === 1 ? 'stays' : 'stay'}` : `nothing left${which}`} in Want`;
  }
  if (o.kind === 'add') return `Add${line && ' to' + line}: ${was!.qty} + ${d.fresh.qty} = ${qty}${now!.status === 'in-cart' ? ' In cart' : ''}${rest}${extra}`;
  if (o.kind === 'replace') return `Replace${line}: ${was!.qty === qty ? `stays ${qty}` : `${was!.qty} becomes ${qty}`}${rest}${extra}`;
  if (rest) return `Update${line}: ${qty} In cart${rest}${extra}`;
  if (now!.status === 'in-cart' && was!.qty === qty) return `Update${line}: ${qty} ${qty === 1 ? 'stays' : 'stay'} In cart${extra}${now!.notes === was!.notes ? '' : '. Your note is added'}`;
  if (now!.status === 'in-cart' && qty > was!.qty) return `Update${line}: ${was!.qty} In cart becomes ${qty}${extra}`;
  const less = o.changes.map(({ was, now }, i) => `${i ? name(was!) + ': ' : ''}${now!.status === 'dropped' ? `${was!.qty} In cart becomes Dropped` : `${now!.qty} In cart instead of ${was!.qty}${i ? '' : extra}`}`);
  return `Update${line}: ${less.join('. ')}. Nothing goes back to Want`;
}

/** After a save. on: the name of the list, when there are several. */
export function savedText({ saved, same }: Pick<SaveResult, 'saved' | 'same'>, cart: boolean, on?: string): string {
  const merged = saved.filter((x) => x.merged).length, n = same.length;
  const kept = same.some((x) => x.unused) ? ` The project, tags or notes you chose were not added to ${n === 1 ? 'it' : 'them'}.` : '';
  if (!saved.length) return `Nothing to change: the same number is In cart already${on === undefined ? '' : ` on ${on}`}.${kept}`;
  return `Saved ${saved.length}${on === undefined ? '' : ' to ' + on}${merged ? ` (${merged} ${cart ? 'updated' : 'merged with existing'})` : ''}`
    + (n ? `. ${n} ${n === 1 ? 'was' : 'were'} In cart already, with the same number.${kept}` : '');
}
