# OpenCart on your computer

OpenCart is a small add-on for Google Chrome. It shows our shared shopping list: what to buy, which size, how many, from which shop, and who asked for it. When you mark something as bought, everyone sees it.

You need: Chrome on a computer, the file **OpenCart.zip** (open [Releases](https://github.com/kpkrisnop/opencart-extension/releases) and click it under **Assets** of the version at the top), and the **Notion key** from the person who shares the list. No shared list yet? See [notion.md](notion.md).

> **Keep the key private.** It is like a password: anyone who has it can read, change and delete the whole shared list. Do not forward it or put it in a group chat. If someone else may have seen it, tell the person who gave it to you.

## 1. Install (once)

1. Double-click **OpenCart.zip**. On Windows, right-click it and choose **Extract All**. You get a folder called **OpenCart**.
2. Move that folder to a place where it can stay, such as Documents. Chrome uses it every day, so do not delete it.
3. In Chrome, type `chrome://extensions` in the address bar and press Enter.
4. Turn on **Developer mode** (top right).
5. Click **Load unpacked** (top left) and choose the **OpenCart** folder.
6. Click the puzzle piece next to the address bar, then the pin beside **OpenCart**. Its button now stays visible.

## 2. The welcome page (once)

After the install a page opens by itself: **What is your name?** It has three steps. You can close it and go on later: click the OpenCart button, then **List**, then the gear at the top right (**Settings**), then **Show the first steps again**.

1. **Your name:** type it and click **Continue**. Others see who added an item and whose account got which price. Without a name you cannot save items.
2. **Shared list:** choose **I have a key**, paste the key and click **Connect**. Then click **Use "OpenCart"**. The name in the button is the name of our list. If the key opens several databases, choose the list under **Choose…** and click **Use this one**.
   No key yet? Click **Only on this computer for now**. Add the key later in Settings: the pencil of the list, then **Add a key**.
3. **Save the first item:** the page says how. Click **Open the list** to see the items. They appear within a minute or two.

To change your name or the shared list later: click the OpenCart button, then **List**, then the gear at the top right (**Settings**). There, click the pencil of the list and choose under **Database**. Nothing changes until you click the button that names it. Do **not** choose **New database in the page "…"**: that starts a second, empty list.

## 3. Every day

- **See the list:** click the OpenCart button, then **List**. It updates every minute while it is open. **Refresh** updates it now.
- **See only what is still to buy:** click **Want**.
- **Open the shop page:** click the small arrow at the end of the row.
- **After buying at Shopee:** open **My Purchases** in Shopee (การซื้อของฉัน) and click the OpenCart button. Tick what you want on our list, correct the quantity if it is wrong, and click **Save … as Bought**. **Already saved** means that this computer saved that order before.
- **After buying anywhere else:** change **Want** to **Bought** at the end of the row.
- **Add something:** on the product's page in the shop, click the OpenCart button, check the size and the quantity, and click **Save as Want**. Have you put it in the shop's cart already? Then click **Save as In cart**.
- **Your cart:** open the cart in the shop, click the OpenCart button, take the tick off what you do not want, and click **Save … selected**. These lines are In cart.
- **Every save makes new lines.** The date and time on a line say when it was saved. Nothing that is on the list changes. If you do not need an older line any more, delete it.
- **×0** means the quantity is not known. Ask the person who added it.

OpenCart never buys or pays for anything. You always do that yourself in the shop.

**Delete removes the item for everyone.** For something you bought, use **Bought** instead. Deleted by mistake? Click **Undo** in the message at the bottom. It is there for about 10 seconds.

**More than one list?** Skip this if you got one key. You see only the lists whose key you have. For another one, open **Settings**, click **Add a list**, type its name and click **Add**. Below it, click **Add a key**, paste its key and click **Add key**. Then choose the list under **Database** and click **Connect to "…"**. Click the name at the top of the list to change to the other one. Before you save, look at the button: it says which list the item goes to. More: [notion.md](notion.md#several-lists-on-one-computer).

## 4. Updates

**Shops:** when a shop changes its website, the fix arrives by itself, once a day while Chrome is open. You do not download anything. To get it now, open **Settings** and click **Update shops**.

**The program:** you need a new **OpenCart.zip** only when OpenCart itself changes. OpenCart looks for a new version once a day. When there is one, a note above the list says so, for example **OpenCart 1.9.0 is out**. Click **Get it** and do the steps below. **Later** hides the note until the next version. To look now, open **Settings** and click **Check for a new version** at the bottom. The check sends nothing about you or your list.

Your version is at the bottom of **Settings** too. Not there? Then you have 1.8.1 or older, which does not tell you about new versions: do the steps below once.

1. Download the new **OpenCart.zip** from [the newest version](https://github.com/kpkrisnop/opencart-extension/releases/latest), if you have not yet, and unzip it.
2. Put the new **OpenCart** folder in the same place as the old one and choose **Replace**.
3. Right after that, open `chrome://extensions` and click the round arrow (**Reload**) on the OpenCart card. Starting Chrome again is not enough. If you forget it, OpenCart shows **Update is ready**: click **Restart OpenCart** there.

Your name, the key and the list stay. If you never entered a name, OpenCart asks for it before you save the next item. Do not click **Remove**: then you have to do step 2 again.

## If something is wrong

| You see | Do this |
|---|---|
| Only the button **Start onboarding** | Click it and type your name. Then open the shop page and click the OpenCart button again. |
| The list is empty | Wait a minute, then click **Refresh**. Still empty: open Settings. Under **Lists** it must say **Notion, synced**. |
| Notion cannot be reached | Check the internet. Your changes are kept and sent later. |
| Notion does not accept the key | Ask for the new key. Then Settings, **Notion keys**, the pencil of the key, **Replace the key**. |
| Settings says **Update OpenCart to use the newest version** | Install the new OpenCart.zip: step 4. |
| Chrome asks about developer mode extensions | Keep OpenCart on. |
| Anything else | Send a picture of the screen to the person who shares the list. The key does not show in it. |
