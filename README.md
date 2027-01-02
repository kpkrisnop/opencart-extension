# OpenCart (Chrome extension)

Save products from any shop into your shopping list: name, price, variants, quantity, store, details and picture. Works on product pages, whole carts and Shopee's page of orders. A product page has two buttons: **Save as Want** for something you still have to buy, and **Save as In cart** for something you have put in the shop's cart already. What you save from a cart is In cart, and what you save from your orders is Bought. Add tags, projects and notes, and share a list between several computers through your own Notion database. You can keep several separate lists, for example company and private; each is shared only with the people who have its key.

The list works like a logbook: every save adds new lines with the date and time, and never changes a line that is already there. Sort it by price, name, date or who added the item. Tick items to move or copy them to another list, and **Undo** takes it back. A delete has **Undo** too. Lines of the same product can be combined into one, and the list can be grouped by shop or show only what has become cheaper. In Settings each Notion key has a name and shows which lists use it.

![Demo: OpenCart reads a product page, and a click on Save as Want puts a lamp on the blue list Company. There the items are sorted by price, and the lamp and a speaker are moved to the purple list Private, with Undo in the message. A lamp was saved there before: its line stays as it was, and each line shows when it was saved. Its button opens the shop again, with a card that says what was saved](docs/demo.gif)

*Illustrated demo of v1.10.0, with a made-up shop.*

Working name. Not related to the OpenCart e-commerce platform (opencart.com).

**Early version.** Sharing through Notion worked in a first trial with a real Notion database, but no team has used it for daily work yet. Start with a new, empty database. OpenCart never buys, checks out or pays.

| Shop | Product page | Cart page | Page of orders |
|---|---|---|---|
| Shopee TH | yes | yes | yes |
| AliExpress, HomePro, Thaiwatsadu | yes | yes | no |
| LnwShop (เทพช็อป) shops, also on their own domain | yes | no | no |
| Any other shop | general reader; check the values | no | no |

## Install

Open [Releases](https://github.com/kpkrisnop/opencart-extension/releases), click **OpenCart.zip** under **Assets** of the version at the top, and follow [docs/install.md](docs/install.md). Connecting Notion: [docs/notion.md](docs/notion.md).

Fixes for shops arrive by themselves, once a day while Chrome is open. To get them now, open Settings and click **Update shops**. You need a new OpenCart.zip only when the program itself changes. OpenCart asks GitHub once a day whether there is a newer version and tells you above the list and in its popup. It sends nothing about you or your list, and it does not install the new version by itself.

**You have 1.2.2 or older?** It cannot update shops. Install the newest OpenCart.zip once: [step 4 of the guide](docs/install.md#4-updates).

## Change it with an AI agent

Each shop is one JSON file in `adapters/`, so an agent can fix a shop or add a new one. The skill tells it how:

```sh
npx skills add kpkrisnop/opencart-extension
```

Then ask your agent, for example: *"Use the opencart-adapter skill. OpenCart reads the wrong price on this shop: <link>"* or *"Add support for <shop>"*. It needs Node.js and git. The skill explains how to get the code, build it, and test your own version without losing your list.

To share a fix, open a pull request with only the shop's file and `adapters/index.json`. After it is merged, everyone receives it without a new OpenCart.zip. No GitHub account? Send the shop's JSON file to the person who gave you OpenCart.

For a page that needs a login, such as a cart, open it yourself and click **Report a problem** in OpenCart. It saves the page to your Downloads for the agent. Never add it to a pull request, and check it for personal data before you share it with anyone.

## Ask an AI app about your list

If your list is connected to Notion, an AI app that can open your Notion can also read and change it: *"What is still on my list for the workshop, and what does it cost?"*, *"Mark the drill as bought"*, *"Add this link, 2 pieces"*. The skill `opencart-list` tells it how. You need no code and no Notion key for this. The AI app can change what everyone on the list sees; the skill tells it to ask before it deletes.

In Claude, on a computer:

1. Connect Notion in Claude's settings, if it is not connected yet, and give it access to the database of your list.
2. Open [the skill's file](skills/opencart-list/SKILL.md) and click the download button above the text. Put the file `SKILL.md` in a new folder named `opencart-list`, and make a ZIP file of that folder (Mac: right-click, **Compress**; Windows: right-click, **Compress to ZIP file**).
3. In Claude, open **Settings > Capabilities** and check that **Code execution and file creation** is on. Its name can also be **Create and edit files**.
4. Click **Plugins** in the sidebar, then **Add** and **Upload plugin**, and choose the ZIP file. If your sidebar shows **Customize** instead: **Customize > Skills**, **+**, **Create skill**, **Upload a skill**. ([Claude's own guide](https://support.claude.com/en/articles/12512180-using-skills-in-claude))
5. Start a new chat and ask: *"What is on my OpenCart list?"*

With Claude Code, Codex, Cursor and other agents that read skills:

```sh
npx skills add kpkrisnop/opencart-extension --skill opencart-list
```

## For developers

```sh
npm install
npm run zip:share      # .output-fixed-id/chrome-mv3 and OpenCart.zip
npm run typecheck && npm test
```

- `src/lib/` reading engine, data model, local store. `src/entrypoints/` popup, list, side panel, settings. `src/ui/` shared UI. `src/sinks/` Notion sync.
- `adapters/` one JSON per shop. Format: [docs/adapters.md](docs/adapters.md).
- `fixtures/<site>/` saved pages with their true values. **None are included here**, because they are copies of shop pages, so the tests that need them are left out too. Make your own with `node cli/opencart.mjs snapshot` or **Report a problem**.

No license has been chosen yet.
