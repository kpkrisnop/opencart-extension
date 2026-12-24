import { BUILD_ID, RESTART_TRIED } from '@/lib/build';
import { dbOf } from '@/lib/db';
import { known, MAIN } from '@/lib/lists';
import type { Message } from '@/lib/messages';
import { checkNewest } from '@/lib/newest';
import { openItems, watchTabsForOverlay } from '@/lib/open-tabs';
import { updateShops, watchShops } from '@/lib/shops';
import { settleKeys } from '@/sinks/keys';
import { explain } from '@/sinks/notion';
import { clearRemoved, removeList } from '@/sinks/remove';
import { resumeOrders, runOrder } from '@/sinks/transfer';
import { requestSync, watchWaiting } from '@/sinks/sync';

export default defineBackground(() => {
  // Keep the Notion token and the downloaded adapters out of reach of scripts running in web pages.
  browser.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });
  // The restart helped, because this worker runs. After going back, the same build may be tried again.
  browser.storage.local.get(RESTART_TRIED).then((s) => { if (s[RESTART_TRIED] === BUILD_ID) return browser.storage.local.remove(RESTART_TRIED); }).catch(() => {});
  watchTabsForOverlay();
  watchShops();
  watchWaiting();
  resumeOrders().catch((e) => console.error('OpenCart: moves', e));
  settleKeys().catch((e) => console.error('OpenCart: keys', e));
  clearRemoved().catch((e) => console.error('OpenCart: removed lists', e));
  browser.runtime.onInstalled.addListener(({ reason }) => { if (reason === 'install') browser.tabs.create({ url: browser.runtime.getURL('/welcome.html') }); });
  browser.runtime.onMessage.addListener((msg: Message, sender, reply) => {
    (async () => {
      if (msg.type === 'sync') return requestSync(msg.list ?? MAIN, msg).catch((e) => ({ error: explain(e) }));
      if (msg.type === 'move') return runOrder(msg.order, msg.key);
      if (msg.type === 'remove-list') return settleKeys().then(async () => ({ removed: await removeList(msg.list, msg.told) })); // its key stays, under Notion keys
      if (msg.type === 'version') return BUILD_ID;
      if (msg.type === 'update-shops') return updateShops();
      if (msg.type === 'check-newest') return checkNewest().then(() => true);
      if (msg.type === 'open-items') return openItems((await dbOf(await known(msg.list ?? MAIN)).items.bulkGet(msg.ids)).filter((x) => !!x), msg.how, msg.how && sender.tab);
    })().then(reply, (e) => reply({ error: String(e) }));
    return true; // async reply
  });
});
