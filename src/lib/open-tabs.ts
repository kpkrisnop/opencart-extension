import type { Item } from './schema';
import { variantText } from './variants';

export interface OverlayData { name: string; variant: string | null; qty: number; price: number | null; currency: string | null }

// One storage entry per tab: tabs finish loading at the same time, and storage has no atomic update.
const key = (tabId: number) => 'overlay:' + tabId;

export const hasLink = (it: Item) => /^https?:/i.test(it.url);

/** Open each item in a background tab; the overlay with the saved variant/qty is shown once the tab loads. */
export async function openItems(items: Item[]) {
  for (const it of items.filter(hasLink)) {
    const tab = await browser.tabs.create({ url: it.url, active: false }).catch(() => null); // a refused link must not stop the rest
    if (tab?.id === undefined) continue;
    const data: OverlayData = { name: it.name, variant: variantText(it.variants) || null, qty: it.qty, price: it.price, currency: it.currency };
    await browser.storage.session.set({ [key(tab.id)]: data });
    // A fast page can finish loading before the entry was stored: inject now.
    if ((await browser.tabs.get(tab.id).catch(() => null))?.status === 'complete') await injectPending(tab.id);
  }
}

async function injectPending(tabId: number) {
  const data = (await browser.storage.session.get(key(tabId)))[key(tabId)] as OverlayData | undefined;
  if (!data) return;
  try {
    await browser.scripting.executeScript({ target: { tabId }, func: showOverlay, args: [data] });
  } catch { return; } // an error page: keep the entry for the reload
  await browser.storage.session.remove(key(tabId));
}

export function watchTabsForOverlay() {
  browser.tabs.onUpdated.addListener((tabId, info) => {
    if (info.status === 'complete') injectPending(tabId);
  });
}

/** Injected into the shop page. Self-contained: no imports. */
export function showOverlay(d: OverlayData) {
  document.getElementById('opencart-overlay')?.remove();
  const box = document.createElement('div');
  box.id = 'opencart-overlay';
  box.setAttribute('role', 'status');
  box.style.cssText =
    'position:fixed;top:12px;right:12px;z-index:2147483647;max-width:320px;padding:12px 36px 12px 14px;border-radius:10px;' +
    'background:#111;color:#fff;font:13px/1.45 system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.35)';
  const line = (label: string, value: string) => {
    const p = document.createElement('div');
    const b = document.createElement('b');
    b.textContent = label + ' ';
    p.append(b, value);
    box.append(p);
  };
  const title = document.createElement('div');
  title.textContent = 'OpenCart: saved choice';
  title.style.cssText = 'font-weight:600;margin-bottom:4px;opacity:.7';
  box.append(title);
  line('Variant:', d.variant || '(none)');
  line('Qty:', String(d.qty));
  if (d.price !== null) line('Saved price:', `${d.price} ${d.currency ?? ''}`.trim());
  const x = document.createElement('button');
  x.textContent = '×';
  x.setAttribute('aria-label', 'Close');
  x.style.cssText = 'position:absolute;top:6px;right:8px;background:none;border:0;color:#fff;font-size:18px;cursor:pointer';
  x.onclick = () => box.remove();
  box.append(x);
  document.body.append(box);
}
