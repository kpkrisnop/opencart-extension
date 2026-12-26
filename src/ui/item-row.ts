import './item-row.css';
import { hasLink } from '../lib/open-tabs';
import { STATUSES, type Item, type Status } from '../lib/schema';
import { variantText } from '../lib/variants';
import { chip } from './chips';
import { h } from './h';
import { icon } from './icons';
import { priceLabel } from './label';
import { money, siteName, STATUS_LABEL } from './logic';

// How a line of the list looks. Every place that shows a line takes it from here, so that people know it again.

/** What can be done with a line where it stands. */
export interface RowUse {
  ticked: boolean;
  tick(on: boolean): void;
  /** Open for editing. The editor itself is not part of the line. */
  open: boolean;
  toggle(): void;
  setStatus(to: Status): void;
  /** The label is a button that shows the price history. */
  history(label: HTMLElement): void;
  /** A click on the link to the shop, with any button of the mouse. */
  shop(e: MouseEvent): void;
  /** A purchase that may be this line waits on the page To sort. */
  waits?: { qty: number; href: string; newTab: boolean };
}

/** The picture of a product, or the sign for a missing one. */
export function picture(src: string | null | undefined): HTMLElement {
  const none = () => h('span', { class: 'noimg' }, icon('noimg'));
  if (!src) return none();
  const img = h('img', { alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', src, onerror: () => img.replaceWith(none()) });
  return img;
}

// What a row and a card have in common. Without use there is nothing to click in it, and all of it may stand in a button: so only spans.
const check = (it: Item, use: RowUse) => h('input', { type: 'checkbox', checked: use.ticked, 'aria-label': 'Select ' + it.name, 'data-testid': 'row-check', onchange: (e: Event) => use.tick((e.target as HTMLInputElement).checked) });
const about = (it: Item, use?: RowUse) => h('span', { class: 'about' },
  use ? h('button', { class: 'name', title: it.name, 'data-testid': 'row-name', 'aria-expanded': String(use.open), onclick: () => use.toggle() }, it.name) : h('span', { class: 'name', title: it.name }, it.name),
  h('span', { class: 'sub' }, [variantText(it.variants), siteName(it.site), it.seller && it.seller !== siteName(it.site) ? it.seller : null,
    it.originalPrice && it.price !== null && it.originalPrice > it.price ? 'was ' + money(it.originalPrice, it.currency) : null].filter(Boolean).join(' · ')),
  // Only a word on the line. Whether that purchase belongs to it is decided on the page To sort.
  use?.waits && h('a', { class: 'waits', href: use.waits.href, target: use.waits.newTab ? '_blank' : null, 'data-testid': 'row-waits' }, `${use.waits.qty} bought, waiting to be sorted`));
const chips = (it: Item) => h('span', { class: 'tags' }, it.project ? chip('projects', it.project) : null, ...it.tags.map((t) => chip('tags', t)));
const by = (it: Item) => h('span', { class: 'by', title: it.addedBy ? 'added by ' + it.addedBy : null }, ...(it.addedBy ? [h('small', {}, 'added by '), it.addedBy] : []));
const qty = (it: Item) => h('span', { class: 'num' }, '×' + it.qty);
const status = (it: Item, use?: RowUse) => h('span', { class: 'st s-' + it.status }, icon(it.status), use
  ? h('select', { class: 'status', 'aria-label': 'Status of ' + it.name, 'data-testid': 'row-status', onchange: (e: Event) => use.setStatus((e.target as HTMLSelectElement).value as Status) },
    ...STATUSES.map((s) => h('option', { value: s, selected: s === it.status }, STATUS_LABEL[s])))
  : h('span', { class: 'status' }, STATUS_LABEL[it.status]));
const shopLink = (it: Item, use: RowUse) => !hasLink(it) ? h('span', {}) : h('a', { class: 'open', href: it.url, target: '_blank', rel: 'noreferrer', 'data-testid': 'row-open', 'aria-label': 'Open ' + it.name + ' in the shop', title: 'Open in the shop', onclick: use.shop, onauxclick: use.shop }, icon('open'));
const box = (it: Item, use: RowUse) => ({ role: 'group', 'aria-label': it.name, 'data-testid': 'row', 'data-id': it.id, state: ` r-${it.status}${use.ticked ? ' sel' : ''}${use.open ? ' editing' : ''}` });

/** A line as a row. Without use it is only to look at. */
export function itemRow(it: Item, use?: RowUse): HTMLElement {
  const cells = h('span', { class: 'cells' }, use && check(it, use), priceLabel(it, use?.history),
    h('span', { class: 'product' }, h('span', { class: 'pic' }, picture(it.images[0])), about(it, use)), chips(it), qty(it), use && by(it), status(it, use), use && shopLink(it, use));
  if (!use) return h('span', { class: 'row still r-' + it.status }, cells);
  const { state, ...attrs } = box(it, use);
  return h('div', { class: 'row' + state, ...attrs }, cells);
}

/** A line as a card of the gallery. The product stands on the shelf, and its price label hangs on the shelf's edge. */
export function itemCard(it: Item, use: RowUse): HTMLElement {
  const { state, ...attrs } = box(it, use);
  return h('div', { class: 'card' + state, ...attrs },
    h('div', { class: 'pic' }, picture(it.images[0]), h('label', { class: 'tick' }, check(it, use))),
    h('div', { class: 'ledge' }, priceLabel(it, use.history), qty(it)),
    about(it, use), chips(it), it.addedBy ? by(it) : null,
    h('div', { class: 'foot' }, status(it, use), shopLink(it, use)));
}
