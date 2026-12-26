import type { Item } from '../lib/schema';
import { price } from './label';
import { historyPoints, toBuy } from './logic';

/** The price points of one line, beside its history cell. One box for the page, outside the list, so nothing cuts it off. */
export function historyTip(find: (id: string) => { cell: HTMLElement | null; item: Item } | null) {
  const el = document.createElement('div');
  el.className = 'tip';
  el.id = 'history-tip';
  el.hidden = true;
  el.setAttribute('role', 'tooltip');
  el.dataset.testid = 'history-tip';
  document.body.append(el);

  let on: { id: string; cell: HTMLElement } | null = null;
  let dismissed = ''; // closed with Escape: stays closed until the pointer or the focus has left
  let quiet = false; // the list is being rebuilt: focus moves that the user did not make
  let opening = 0, closing = 0;

  const text = (cls: string, s: string) => { const x = document.createElement('span'); x.className = cls; x.textContent = s; return x; };
  /** Names and currencies come from pages and Notion: only ever set as text. Yellow marks the lowest price, and only while the item is still to buy. */
  function fill(it: Item) {
    const points = historyPoints(it), days = points.map((p) => new Date(p.at).toDateString()), named = points.some((p) => p.by);
    const ul = document.createElement('ul');
    ul.append(...points.map((p, i) => {
      const li = document.createElement('li'), cost = price(p.price, p.currency, 8);
      cost.classList.add('tip-price');
      if (p.lowest) li.className = 'lowest';
      const sameDay = days.indexOf(days[i]!) !== days.lastIndexOf(days[i]!);
      li.append(
        text('tip-date', new Date(p.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', ...(sameDay && { hour: '2-digit', minute: '2-digit' }) })),
        cost,
        text('tip-by' + (p.by ? '' : ' none'), p.by || (named ? 'unknown' : '')),
        text(p.lowest ? 'tip-low' : '', p.lowest ? 'lowest' : ''));
      return li;
    }));
    el.classList.toggle('buy', toBuy(it));
    el.replaceChildren(text('vh', 'Price history'), ul);
  }

  /** Above the cell where there is room, else below, and never over a menu, a tick box or a shop link if that can be helped. */
  function place() {
    if (!on) return;
    const c = on.cell.getBoundingClientRect(), w = document.documentElement.clientWidth, H = innerHeight, edge = 8, gap = 6;
    if (c.bottom < 0 || c.top > H) return hide(); // scrolled away
    const top = el.scrollTop;
    el.style.maxHeight = '';
    const need = el.offsetHeight, W = el.offsetWidth, x = (left: number) => Math.max(edge, Math.min(left, w - W - edge));
    const taken = [...document.querySelectorAll('.list :is(select, .open, input[type=checkbox]), .bulk :is(select, button, input), .views')].map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.bottom > 0 && r.top < H);
    const spot = (left: number, up: boolean, from: number) => {
      const inWay = taken.filter((r) => r.right > left && r.left < left + W && (up ? r.top < from : r.bottom > from));
      const room = up ? from - Math.max(edge, ...inWay.map((r) => r.bottom + 2)) : Math.min(H - edge, ...inWay.map((r) => r.top - 2)) - from;
      return { left, up, from, room };
    };
    const above = c.top - gap, below = c.bottom + gap, right = x(c.right - W), left = x(c.left);
    const spots = [spot(right, true, above), spot(left, true, above), spot(right, false, below), spot(left, false, below)];
    if (c.left - gap - W >= edge) spots.push(spot(c.left - gap - W, true, c.bottom)); // beside the cell
    const most = spots.reduce((a, b) => (b.room > a.room ? b : a));
    // Too little room to read anything: over the controls, on the larger side.
    const s = spots.find((p) => p.room >= need) ?? (most.room >= 90 ? most : above >= H - below ? { left: right, up: true, from: above, room: above - edge } : { left: right, up: false, from: below, room: H - below - edge });
    const height = Math.min(need, Math.max(s.room, 60));
    el.style.maxHeight = height + 'px';
    el.style.left = s.left + 'px';
    el.style.top = (s.up ? s.from - height : s.from) + 'px';
    el.scrollTop = top;
  }
  const onScroll = (e: Event) => { if (e.target !== el) place(); };
  const onKey = (e: KeyboardEvent) => {
    if (!on) return;
    if (e.key === 'Escape') { e.preventDefault(); dismissed = on.id; hide(); return; } // the manual beside the list stays open
    // A long history scrolls from its cell, as the box itself takes no focus.
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && document.activeElement === on.cell && el.scrollHeight > el.clientHeight) {
      e.preventDefault();
      el.scrollBy(0, e.key === 'ArrowDown' ? 40 : -40);
    }
  };

  function show(cell: HTMLElement, it: Item) {
    clearTimeout(opening);
    clearTimeout(closing);
    if (on?.cell === cell) return;
    hide();
    on = { id: it.id, cell };
    fill(it);
    el.hidden = false;
    el.scrollTop = 0;
    cell.setAttribute('aria-describedby', el.id);
    place();
    addEventListener('resize', place);
    addEventListener('scroll', onScroll, true);
    document.addEventListener('keydown', onKey, true);
  }
  function hide() {
    clearTimeout(closing);
    on?.cell.removeAttribute('aria-describedby');
    on = null;
    el.hidden = true;
    removeEventListener('resize', place);
    removeEventListener('scroll', onScroll, true);
    document.removeEventListener('keydown', onKey, true);
  }
  const wanted = () => !!on && (document.activeElement === on.cell || on.cell.matches(':hover') || el.matches(':hover'));
  /** Not at once: the pointer may be on its way from the cell to the box. */
  const hideSoon = () => { clearTimeout(closing); closing = window.setTimeout(() => { if (!wanted()) hide(); }, 150); };
  el.addEventListener('pointerleave', hideSoon);

  return {
    bind(cell: HTMLElement, it: Item) {
      cell.addEventListener('pointerenter', (e) => {
        if (e.pointerType === 'touch' || dismissed === it.id) return; // a tap comes as a click
        clearTimeout(opening);
        // Not for a pointer on its way to the status menu, and not when the line went away meanwhile.
        opening = window.setTimeout(() => { if (cell.isConnected && cell.matches(':hover')) show(cell, it); }, 350);
      });
      cell.addEventListener('pointerleave', () => { if (dismissed === it.id) dismissed = ''; clearTimeout(opening); hideSoon(); });
      cell.addEventListener('focus', () => { if (!quiet && dismissed !== it.id) show(cell, it); });
      cell.addEventListener('blur', () => { if (quiet) return; if (dismissed === it.id) dismissed = ''; if (on?.cell === cell && !wanted()) hide(); });
      cell.addEventListener('click', () => { dismissed = ''; show(cell, it); });
    },
    /** Rebuild the list with an open box: it follows its line to the new cell, with the new points. */
    during(rebuild: () => void) {
      quiet = true;
      try { rebuild(); } finally { quiet = false; }
      if (dismissed && !find(dismissed)?.cell?.isConnected) dismissed = ''; // the line is gone, and the pointer with it
      if (!on) return;
      const now = find(on.id);
      if (!now?.cell?.isConnected) return hide();
      if (now.cell !== on.cell) {
        const top = el.scrollTop;
        show(now.cell, now.item);
        el.scrollTop = top;
        hideSoon(); // the line may have moved away from the pointer
      } else place();
    },
  };
}
