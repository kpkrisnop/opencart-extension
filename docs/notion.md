# Share the list through Notion

Everyone who connects OpenCart to the same Notion database works on one list. Each computer keeps its own full copy, so the list also works offline.

1. Open Notion's [Developer portal](https://app.notion.com/developers/connections) and select **New connection** (any name, e.g. OpenCart; authentication method **API token**). You must be a workspace owner. On its **Configuration** tab, allow read, update and insert content. Notion used to call this an internal integration.
2. Copy the API token from the same tab. Do not paste it into a chat or a file.
3. In Notion, open the page that should hold the database. Page menu (•••) > Connections > Add connection > your connection.
4. In OpenCart, open the list and click the gear (Settings). Paste the token, click **Connect**.
5. First computer: pick that page and click **Create database**. Every other computer: pick the existing database and click **Use this one**. Missing columns are added to it.
6. OpenCart first loads the shared list, then sends the items that Notion lacks. Nothing already in the list is replaced.
7. Under **Your name**, fill in who uses this computer. New items then say who added them.

The key can read and change the whole database. Give it access to that database or page only, and replace it when someone leaves.

## How it works

- **When:** opening the list, the side panel or the save window, every minute while the list or side panel is visible, on **Refresh**, and after each save, edit or delete. Two open lists read once. There is no timer while everything is closed: something saved offline is sent with the next save, or when the list opens.
- **Edits:** only the fields you changed are sent, after reading the row. If two people changed the same field, the last save wins. Changes to other fields are both kept.
- **Deleting** in OpenCart moves the row to the Notion trash, and the item disappears from every list. Trashing a row in Notion does the same, even if someone still had an unsent edit; other computers notice when they open the list, or within about 5 minutes. Restore the row in Notion and the item returns.
- Deleting while Notion is not connected is local only. The item returns when you connect again.
- Nothing is removed from this computer because Notion cannot be read (offline, wrong key, database or a page around it not shared or in the trash). A row deleted for good from the Notion trash before a computer saw it also stays on that computer. Editing it there makes a new row. The same goes for a row you move to another database: the moved row is left alone.
- If OpenCart cannot see every page around the database (step 3 done for the database only) and **all** rows are in the trash, it cannot tell this from a trashed page. It then keeps the items and says that the database is in the trash. Delete the items in OpenCart instead.
- Rows you archive in Notion stay on the list.
- Two people saving the same product make two items.
- Rows are matched by the **Item ID** column. Do not edit or copy it. A row without one is left alone. If two rows have the same ID, every computer uses the oldest; deleting that item in OpenCart trashes both.

## Editing in Notion

You can edit rows by hand. A value OpenCart cannot use is ignored and the item keeps what it had: an empty name, a quantity of 0 or nothing, an unknown status, a link that is not http(s), an uploaded picture. The odd cell stays until the item is edited in OpenCart. A new row with an odd or empty quantity shows **×0** in the list, meaning "unknown". Clearing notes, tags, project, price and other optional cells clears them everywhere.

Do not rename or delete columns, or change their type (the title may be renamed). If it happens, OpenCart names the column and syncs the others. Change it back, or choose the database again with **Use this one**, which adds a missing one. Cells that came back empty are then filled in from the computers.

## What does not travel

Price history (each computer builds its own from the prices it sees), pictures after the first, and the reader version. Descriptions are cut at 10,000 characters and other texts at 50,000 in Notion; the computer that saved the item keeps the full text.

## Limits

- Commas in tags and projects become spaces, and names that differ only by case are one option (Notion's rules). Names are cut at 100 characters. A row holds at most 100 tags.
- Links longer than 2000 characters are left empty in Notion.
- Shopee's picture addresses get `.jpg` added in Notion, because Notion shows them only with a file extension.
- Notion allows a key 180 requests per minute (600 on Business and Enterprise), shared by all computers. An open list uses 2 a minute, plus one per 100 items every 5 minutes. An edit or a new item costs about 4.
- A long first sync (about 1 to 2 items per second) can be cut off by Chrome. Keep the list open or press **Sync now**: it continues without duplicates.
- Free workspaces can run out of blocks, and each row is one: 1,000 with two or more members, 5,000 with one member if the workspace was created on or after 23 November 2026. New rows then fail; existing rows still update.
- Above 10,000 rows, rows trashed in Notion are no longer noticed.
- The key is stored in this browser's extension storage, unencrypted, and is sent only to api.notion.com. **Disconnect** deletes it.
- API version 2025-09-03 (data sources). Newer versions exist (2026-03-11, 2026-12-01). The last one returns only the title of a row unless columns are asked for, so moving to it needs a change.

## Coming from 1.1.0

The first sync adds the new columns once, fills them, and corrects the Shopee pictures. Where a row and an item differ, Notion wins, except for items still waiting to be sent: there the newer side wins, but "bought" or "dropped" on either side stays. An empty cell never clears a value on this first sync. An item whose row was trashed in Notion while 1.1.0 was in use is sent again; delete it once more to remove it.

Update **every** computer before you go on. 1.1.0 always sends whole rows, so a computer that still runs it can undo a "bought" and other changes made elsewhere. The same goes for an old copy left in Chrome after moving to the [fixed ID](fixed-id.md).

## Messages

Errors show in the list, the side panel and Settings, and go away when the sync works again.

| Message | Fix |
|---|---|
| Notion does not accept the key | Wrong or revoked key: paste a new one in Settings. |
| The database is not shared with this key | Do step 3 for the database, or choose another one. |
| The key may not do this | A permission from step 1 is missing, or a Free workspace is out of blocks. |
| Notion cannot be reached | Check the connection. Changes wait and are sent later. |
| Notion has no usable column | See "Editing in Notion". |
| Items could not be synced | They are tried again with each sync. The message names the item and the reason. |

Tested only against a simulated Notion (`tests/sync.test.ts`, `tests/notion.test.ts`, `tests/sync-queue.test.ts`, `tests/v2-2-review.test.ts`, `e2e/sync.spec.ts`, `e2e/options.spec.ts`).
