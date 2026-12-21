import { db } from '@/lib/db';
import type { Message } from '@/lib/messages';
import { openItems, watchTabsForOverlay } from '@/lib/open-tabs';
import { requestSync } from '@/sinks/sync';

export default defineBackground(() => {
  // Keep the Notion token out of reach of scripts running in web pages.
  browser.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });
  watchTabsForOverlay();
  browser.runtime.onMessage.addListener((msg: Message, _sender, reply) => {
    (async () => {
      if (msg.type === 'sync') return requestSync(msg);
      if (msg.type === 'open-items') return openItems((await db.items.bulkGet(msg.ids)).filter((x) => !!x));
    })().then(reply, (e) => reply({ error: String(e) }));
    return true; // async reply
  });
});
