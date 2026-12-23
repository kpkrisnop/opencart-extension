# Share the list through Notion

Everyone who connects OpenCart to the same Notion database works on one list. Each computer keeps its own full copy, so the list also works offline.

1. Open Notion's [Developer portal](https://app.notion.com/developers/connections) and select **New connection** (any name, e.g. OpenCart; authentication method **API token**). You must be a workspace owner. On its **Configuration** tab, allow read, update and insert content. Notion used to call this an internal integration.
2. Copy the API token from the same tab. Do not paste it into a chat or a file.
3. First computer only: in Notion, make an empty table database. Open it, then its menu (•••) > Connections > Add connection > your connection. The key then sees this database and nothing else.
4. In OpenCart, open Settings (the gear in the list). Paste the token, click **Connect**. On a new computer the welcome page asks for the same, under **I have a key**.
5. Under **Use an existing database**, choose it and click **Use this one**. The welcome page offers the database by its name. If the key sees several, choose the right one: nothing is chosen for you. Do the same on every other computer. Missing columns are added to it.
   - Or let the first computer create one inside a page: add the connection to a page instead (step 3, in the menu of the page), then choose it under **Or create one inside a page** and click **Create database**. When no page is shared, that list is empty, which is fine. It leaves out the saved products, which Notion counts as pages too; with thousands of them it takes a while to fill.
6. OpenCart first loads the shared list, then sends the items that Notion lacks. Nothing already in the list is replaced.
7. **Your name** says who uses this computer. OpenCart asks for it before the first item is saved. New items then say who added them, and each price who saw it. You can also put it on the items this computer saved before there was a name. Items that were ever in Notion or already show a name are not offered: they can be someone else's. Items imported from a file are not offered either, but only if they were imported with 1.5.0 or later: older versions did not note it, so those are counted too. Do not tick the box if they came from another person.

The key can read and change the whole database. Give it access to that database only (or the page it is in), and replace it when someone leaves.

## How it works

- **When:** opening the list, the side panel or the save window, every minute while the list or side panel is visible, on **Refresh**, and after each save, edit or delete. Two open lists read once. There is no timer while everything is closed: something saved offline is sent with the next save, or when the list opens.
- **Edits:** only the fields you changed are sent, after reading the row. If two people changed the same field, the last save wins, except over "bought" (see below). Changes to other fields are both kept.
- **"Bought" wins:** a change to "want", "in cart" or "dropped" that was not sent yet gives way when someone else marked the item as bought meanwhile, and a "bought" that was not sent yet wins over what others chose. If you see "bought" and change it, that counts and is sent. Importing a file follows the same rule: an item that is "bought" here or in the file is "bought" afterwards, whichever is newer. Known limits:
    - Notion cannot refuse a change because the row changed. A "bought" set in the moment between OpenCart's look at the row and its own change of the status (normally under a second) is overwritten. All lists then show the other status, so mark the item again.
    - A computer with OpenCart 1.5.0 or older can still overwrite a "bought" it has not seen. Nothing in Notion tells that from a change made on purpose. Update every computer.
    - If you change "bought" on purpose and Notion does not confirm it, "bought" can come back once when someone else edits the row at that time. Change it again.
- **Deleting** in OpenCart moves the row to the Notion trash, and the item disappears from every list. Trashing a row in Notion does the same, even if someone still had an unsent edit; other computers notice when they open the list, or within about 5 minutes. Restore the row in Notion and the item returns.
- Deleting while Notion is not connected is local only. The item returns when you connect again.
- Nothing is removed from this computer because Notion cannot be read (offline, wrong key, database or a page around it not shared or in the trash). A row deleted for good from the Notion trash before a computer saw it also stays on that computer. Editing it there makes a new row. The same goes for a row you move to another database: the moved row is left alone.
- If OpenCart cannot see every page around the database (it is inside a page, and the connection was added to the database only) and **all** rows are in the trash, it cannot tell this from a trashed page. It then keeps the items and says that the database is in the trash. Delete the items in OpenCart instead.
- Rows you archive in Notion stay on the list.
- Two people saving the same product make two items.
- **Price By** says who saw the current price, because shops show different accounts different prices. `Captured At` says when. The cell holds the name and the price, such as `Som · 1290`. The name counts only while that is the price in **Price**. When only the price is changed, by hand or by an OpenCart before 1.4.0, the lists show no name, and the cell keeps saying whose price the old one was. A save without a name (possible before 1.5.0) empties the cell. Someone else seeing the same price replaces the name. Items saved before 1.4.0 have no name until they are saved again. A changed currency keeps the name. If your database already has a text column called "Price By", OpenCart uses it.
- Rows are matched by the **Item ID** column. Do not edit or copy it. A row without one is left alone. If two rows have the same ID, every computer uses the oldest, and the list names the item so that you can check both rows and delete the newer one; deleting that item in OpenCart trashes both.
- If Notion does not confirm a new item, it shows as waiting for up to 5 minutes while OpenCart looks for its row, so that it is not made twice.

## Editing in Notion

You can edit rows by hand. A value OpenCart cannot use is ignored and the item keeps what it had: an empty name, a quantity of 0 or nothing, an unknown status, a link that is not http(s), an uploaded picture. The odd cell stays until the item is edited in OpenCart. A new row with an odd or empty quantity shows **×0** in the list, meaning "unknown". Clearing notes, tags, project, price and other optional cells clears them everywhere.

To change a price and who saw it, edit **Price** and type only the name in **Price By**. OpenCart adds the price to it with the next sync. A price typed there too, such as `Som · 1,290 THB`, is read. Change the price first, or both before the next sync: a name typed earlier belongs to the earlier price.

Do not rename or delete columns, or change their type (the title may be renamed). If it happens, OpenCart names the column and syncs the others. Change it back, or choose the database again with **Use this one**, which adds a missing one. Cells that came back empty are then filled in from the computers.

## Pictures in Notion

A table shows only small pictures. For large ones, add a **Gallery** view to the database, then open its settings: **Layout** > **Card preview** > **Image**. OpenCart fills the **Image** column with the first picture of each item.

OpenCart puts no copy of the picture into the page of the item. Each picture there would be a block, and a free Notion plan has a limited number of them (see Limits).

## What does not travel

Price history (each computer builds its own from the prices it sees, with the names; a computer that connects later starts with the current price), pictures after the first, and the reader version. Descriptions are cut at 10,000 characters and other texts at 50,000 in Notion; the computer that saved the item keeps the full text.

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

## Coming from 1.3.0

Update all computers together. An older version does not write names. When it saves the price that the name in the cell stands for, that old name counts again.

1.3.0 could miss a change: when an edit was not sent yet and was taken back, a newer value in Notion, such as "bought", stayed hidden on that computer. The first sync after the update corrects these items. Only a cell that was emptied in Notion is not taken over, because it cannot be told from a lost value.

Do not go back to 1.3.0 on a computer that has used 1.4.0. After updating again it could put a name on a price that person never saw, or hide a "bought". If it happened, connect that computer from a fresh Chrome profile: **Disconnect** does not clear what the sync remembered.

## Coming from 1.1.0

The first sync adds the new columns once, fills them, and corrects the Shopee pictures. Where a row and an item differ, Notion wins, except for items still waiting to be sent: there the newer side wins, but "bought" or "dropped" on either side stays. An empty cell never clears a value on this first sync. An item whose row was trashed in Notion while 1.1.0 was in use is sent again; delete it once more to remove it.

Update **every** computer before you go on. 1.1.0 always sends whole rows, so a computer that still runs it can undo a "bought" and other changes made elsewhere. The same goes for an old copy left in Chrome after moving to the fixed ID.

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

Tested only against a simulated Notion (`tests/sync.test.ts`, `tests/notion.test.ts`, `tests/sync-queue.test.ts`, `tests/late-answers.test.ts`, `tests/price-by.test.ts`, `tests/undone.test.ts`, `tests/v2-2-review.test.ts`, `e2e/sync.spec.ts`, `e2e/options.spec.ts`, `e2e/welcome.spec.ts`).
