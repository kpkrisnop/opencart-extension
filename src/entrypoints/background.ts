import { db } from '@/lib/db';
import type { Message } from '@/lib/messages';
import { openItems, watchTabsForOverlay } from '@/lib/open-tabs';
import { updateShops, watchShops } from '@/lib/shops';
import { explain } from '@/sinks/notion';
import { requestSync, watchWaiting } from '@/sinks/sync';

export default defineBackground(() => {
  // Keep the Notion token and the downloaded adapters out of reach of scripts running in web pages.
  browser.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });
  watchTabsForOverlay();
  watchShops();
  watchWaiting();
  browser.runtime.onInstalled.addListener(({ reason }) => { if (reason === 'install') browser.tabs.create({ url: browser.runtime.getURL('/welcome.html') }); });
  browser.runtime.onMessage.addListener((msg: Message, sender, reply) => {
    (async () => {
      if (msg.type === 'sync') return requestSync(msg).catch((e) => ({ error: explain(e) }));
      if (msg.type === 'update-shops') return updateShops();
      if (msg.type === 'open-items') return openItems((await db.items.bulkGet(msg.ids)).filter((x) => !!x), msg.how, msg.how && sender.tab);
    })().then(reply, (e) => reply({ error: String(e) }));
    return true; // async reply
  });
});
