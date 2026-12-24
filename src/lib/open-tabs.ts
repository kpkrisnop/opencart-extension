import type { Item } from './schema';
import { CARD_FONT } from '../ui/card-font';
import { cardData, showCard, type CardData } from '../ui/shop-card';

/** Where a shop's page opens: a tab in front, a tab behind this one, or a window of its own. */
export type OpenHow = 'front' | 'behind' | 'window';

/** A card that waits for its page. opened: when the tab was there. */
interface Pending { data: CardData; opened: number }

// One storage entry per tab: tabs load at the same time, and storage has no atomic update.
const key = (tabId: number) => 'overlay:' + tabId;

export const hasLink = (it: Item) => /^https?:/i.test(it.url);

/** from: the tab of the list. As with a plain link, the new tab stands beside it, tabs opened behind keep their order, and closing the new one leads back. */
async function openTab(url: string, how: OpenHow, from?: { id?: number; windowId?: number }) {
  if (how === 'window') return (await browser.windows.create({ url }))?.tabs?.[0];
  const tab = { url, active: how === 'front' };
  if (from?.id === undefined) return browser.tabs.create(tab);
  const all = await browser.tabs.query({ windowId: from.windowId });
  let index = all.findIndex((t) => t.id === from.id) + 1;
  while (how === 'behind' && index && all[index]?.openerTabId === from.id) index++;
  return browser.tabs.create({ ...tab, openerTabId: from.id, windowId: from.windowId, ...(index && { index }) }).catch(() => browser.tabs.create(tab)); // the list was closed or moved meanwhile
}

/** Open each item. The card with the saved variant and quantity is shown once its page can be read. No page hears where the click came from.
 *  how: a click on one link. It then throws when Chrome refused, so that the click is not lost without a word. */
export async function openItems(items: Item[], how?: OpenHow, from?: { id?: number; windowId?: number }) {
  let opened = 0;
  for (const it of items.filter(hasLink)) {
    let id: number | undefined;
    try { id = (await openTab(it.url, how ?? 'behind', from))?.id; } catch { continue; } // a refused link must not stop the rest
    const at = Date.now();
    opened++;
    if (id === undefined) continue;
    // The page is open. Whatever fails from here costs only the card, and must not open the page a second time.
    try {
      await browser.storage.session.set({ [key(id)]: { data: cardData(it), opened: at } satisfies Pending });
      void look(id); // a fast page can be there already
    } catch { /* no card */ }
  }
  if (how && !opened) throw new Error('Chrome did not open the page.');
}

/** Runs in the page: when it started. Not performance.timeOrigin, which is wrong after the computer has slept. A page that Chrome loaded ahead
 *  of a click starts when it is shown, not when it was loaded. */
export function pageStart() {
  const [nav] = performance.getEntriesByType('navigation') as (PerformanceNavigationTiming & { activationStart?: number })[];
  return Date.now() - performance.now() + (nav?.activationStart ?? 0);
}
/** The first page starts with its tab. Nobody goes to another one within this time. */
const LATEST_MS = 100;

/** The card goes to the first page seen, if that page started no later than LATEST_MS after the tab was opened. After that, or if it started
 *  later, the entry is deleted. Chrome does not tell who made a page change, and a missing card is better than one on a wrong page. */
async function lookNow(tabId: number, complete: boolean, again = 5): Promise<void> {
  const e = (await browser.storage.session.get(key(tabId)))[key(tabId)] as Pending | undefined;
  if (!e) return;
  const drop = () => browser.storage.session.remove(key(tabId));
  let page;
  try {
    [page] = await browser.scripting.executeScript({ target: { tabId }, injectImmediately: true, func: pageStart });
  } catch (x) {
    // An error page, or one no extension may read. Otherwise there is no page yet.
    if (complete || /error page/i.test(String(x))) await drop();
    return;
  }
  if (typeof page?.result !== 'number') return;
  if (page.result > e.opened + LATEST_MS) return drop();
  try {
    // To this document, not to whatever the tab shows by then. Chrome waits until it can be read.
    await browser.scripting.executeScript({ target: { tabId, documentIds: [page.documentId] }, func: showCard, args: [e.data, CARD_FONT] });
  } catch {
    // The document is gone. Or it never was: asked while a tab is still empty, Chrome answers from the first page but with the id of the empty
    // one. Look again, by the same rule: a page that replaced the first one at once still started in time.
    if (again) return lookNow(tabId, complete, again - 1);
  }
  await drop();
}

// One after the other for each tab: Chrome reports a page in several steps.
const queue = new Map<number, Promise<unknown>>();
function inTurn(tabId: number, fn: () => Promise<unknown>) {
  const p = (queue.get(tabId) ?? Promise.resolve()).then(fn).catch(() => {});
  queue.set(tabId, p);
  return p.then(() => { if (queue.get(tabId) === p) queue.delete(tabId); });
}
const look = (tabId: number, complete = false) => inTurn(tabId, () => lookNow(tabId, complete));

export function watchTabsForOverlay() {
  browser.tabs.onUpdated.addListener((tabId, info) => { if (info.status || info.url) void look(tabId, info.status === 'complete'); });
  browser.tabs.onRemoved.addListener((tabId) => { void inTurn(tabId, () => browser.storage.session.remove(key(tabId))); });
}
