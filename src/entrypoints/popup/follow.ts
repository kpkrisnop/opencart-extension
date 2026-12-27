import type { ExtractResult } from '@/lib/extract';
import type { Extracted } from '@/lib/extracted';
import type { Variant } from '@/lib/schema';

/** What happens to the popup's fields when the page is read again. No DOM here, so it can be tested alone. */

const path = (url: string) => url.replace(/[?#].*$/s, '');

/** false: the shopper went to another product, so typed values no longer belong. Ids and links can change with the chosen variant, and a shop
 *  can leave an old id on the page, so neither decides alone. */
export function sameProduct(a: ExtractResult, b: ExtractResult): boolean {
  if (a.mode !== b.mode || a.site !== b.site) return false;
  if (a.mode !== 'item') return true;
  const x = a.items[0]!, y = b.items[0]!;
  const samePath = path(a.pageUrl) === path(b.pageUrl), sameName = x.name === y.name;
  return (samePath && sameName) || (x.productId === y.productId && (samePath || sameName));
}

/** A shop without page loads changes the address first and the product a moment later. Until then the old product stands under the new address. */
export function onlyAddressChanged(a: ExtractResult, b: ExtractResult): boolean {
  const shown = (r: ExtractResult) => JSON.stringify(r.items.map((e) => ({ ...e, url: null, productId: null, sku: null })));
  return a.pageUrl !== b.pageUrl && shown(a) === shown(b);
}

/** One entry of the variant list. from: the entry of the page it shows, null for one added by hand. */
export interface VariantRow { name: string; value: string; from: string | null; typed: boolean }

/** The rows after a new read. Typed rows stay as they are, removed ones stay away, the others show the page. Row objects are kept, so their inputs are too. */
export function followVariants(rows: VariantRow[], removed: ReadonlySet<string>, page: Variant[]): VariantRow[] {
  const lower = (s: string | null) => (s ?? '').trim().toLowerCase();
  const out: VariantRow[] = [];
  page.forEach((v, i) => {
    const from = `${v.name ?? ''}#${page.slice(0, i).filter((o) => o.name === v.name).length}`;
    if (removed.has(from)) return;
    const free = rows.filter((r) => !out.includes(r));
    // A group the shopper typed in by hand wins over the same group on the page.
    const row = free.find((r) => r.from === from) ?? free.find((r) => r.typed && v.name && lower(r.name) === lower(v.name));
    if (!row) out.push({ name: v.name ?? '', value: v.value, from, typed: false });
    else out.push(row.typed ? row : Object.assign(row, { name: v.name ?? '', value: v.value }));
  });
  return [...out, ...rows.filter((r) => r.typed && !out.includes(r))];
}

/** What the shopper did to one row of a cart or of a page of orders. */
export interface RowEdit { ticked: boolean; qty: string }

/** Carries ticks and typed quantities over to the rows of a new read. rowsBefore[i] belongs to edits[i]; fresh says whether a new row is ticked.
 *  orders: rows are told apart by the order and the name, because a read can come without ids, and no choice changes there. */
export function followCart(rowsBefore: Extracted[], edits: RowEdit[], rowsNow: Extracted[], fresh: (e: Extracted, i: number) => boolean, orders = false): RowEdit[] {
  const key = (e: Extracted) => JSON.stringify(orders ? [e.orderId, e.name, e.variants] : [e.productId, e.variants]);
  const left = rowsBefore.map((e, i) => ({ e, edit: edits[i]! }));
  const take = (i: number) => (i < 0 ? undefined : left.splice(i, 1)[0]!.edit);
  const out = rowsNow.map((e) => take(left.findIndex((o) => key(o.e) === key(e))));
  return rowsNow.map((e, i) => {
    if (out[i]) return out[i]!;
    if (orders) return { ticked: fresh(e, i), qty: '' };
    // The variant of a row was changed in the cart: still the same row, when no other row could be meant.
    const old = left.filter((o) => o.e.productId === e.productId);
    const now = rowsNow.filter((o, k) => !out[k] && o.productId === e.productId);
    return old.length === 1 && now.length === 1 ? old[0]!.edit : { ticked: fresh(e, i), qty: '' };
  });
}

/** Runs inside the page, so it must not use anything outside itself. A cheap mark that changes when the page may have changed; reading the page itself costs far more. */
export function pageMark(): string {
  const g = globalThis as any;
  if (!g.__opencartWatch) {
    const events = ['click', 'input', 'change', 'keyup'];
    const w = { id: Math.random(), n: 0, seen: 0 };
    const changed = () => {
      w.n++;
      if (Date.now() - w.seen < 10_000) return;
      // The popup is gone: stop watching.
      mo.disconnect();
      events.forEach((e) => removeEventListener(e, acted, true));
      if (g.__opencartWatch === w) delete g.__opencartWatch;
    };
    // A shop that sets a box's value by script changes no element: look again shortly after each action.
    const acted = () => { changed(); setTimeout(changed, 400); setTimeout(changed, 1500); };
    const mo = new MutationObserver(changed);
    mo.observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'value', 'checked', 'selected', 'content', 'href', 'src', 'aria-checked', 'aria-pressed', 'aria-selected', 'aria-valuenow'] });
    events.forEach((e) => addEventListener(e, acted, true));
    g.__opencartWatch = w;
  }
  const w = g.__opencartWatch;
  w.seen = Date.now();
  return `${w.id} ${w.n} ${location.href}`;
}
