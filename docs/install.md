# OpenCart on your computer

OpenCart is a small add-on for Google Chrome. It shows our shared shopping list: what to buy, which size, how many, from which shop, and who asked for it. When you mark something as bought, everyone sees it.

You need: Chrome on a computer, the file **OpenCart.zip** from [Releases](https://github.com/kpkrisnop/opencart-extension/releases), and the **Notion key** from the person who shares the list. No shared list yet? See [notion.md](notion.md).

> **Keep the key private.** It is like a password: anyone who has it can read, change and delete the whole shared list. Do not forward it or put it in a group chat. If someone else may have seen it, tell the person who gave it to you.

## 1. Install (once)

1. Double-click **OpenCart.zip**. On Windows, right-click it and choose **Extract All**. You get a folder called **OpenCart**.
2. Move that folder to a place where it can stay, such as Documents. Chrome uses it every day, so do not delete it.
3. In Chrome, type `chrome://extensions` in the address bar and press Enter.
4. Turn on **Developer mode** (top right).
5. Click **Load unpacked** (top left) and choose the **OpenCart** folder.
6. Click the puzzle piece next to the address bar, then the pin beside **OpenCart**. Its button now stays visible.

## 2. Connect to the shared list (once)

1. Click the OpenCart button, then **List**. If the button says it cannot read the page, open any shop page first.
2. Click the gear at the bottom left (**Settings**).
3. Type your name under **Your name** and click **Save**.
4. Paste the key into **Notion key (API token)** and click **Connect**.
5. Under **Or use an existing database**, choose **OpenCart** and click **Use this one**.
   Do **not** click **Create database**: that starts a second, empty list.
6. Click **Back to the list**. The items appear within a minute or two.

## 3. Every day

- **See the list:** click the OpenCart button, then **List**. It updates every minute while it is open. **Refresh** updates it now.
- **See only what is still to buy:** click **Want**.
- **Open the shop page:** click the small arrow at the end of the row.
- **After buying:** change **Want** to **Bought** at the end of the row.
- **Add something:** on the product's page in the shop, click the OpenCart button, check the size and the quantity, and click **Save item**.
- **×0** means the quantity is not known. Ask the person who added it.

OpenCart never buys or pays for anything. You always do that yourself in the shop.

**Delete removes the item for everyone.** For something you bought, use **Bought** instead.

## 4. When there is a new version

1. Download and unzip the new **OpenCart.zip**.
2. Put the new **OpenCart** folder in the same place as the old one and choose **Replace**.
3. Open `chrome://extensions` and click the round arrow on the OpenCart card.

Your name, the key and the list stay. Do not click **Remove**: then you have to do step 2 again.

## If something is wrong

| You see | Do this |
|---|---|
| The list is empty | Wait a minute, then click **Refresh**. Still empty: Settings, and check that it says **Connected**. |
| Notion cannot be reached | Check the internet. Your changes are kept and sent later. |
| Notion does not accept the key | Ask for the new key and paste it in Settings. |
| Chrome asks about developer mode extensions | Keep OpenCart on. |
| Anything else | Send a picture of the screen to the person who shares the list. The key does not show in it. |
