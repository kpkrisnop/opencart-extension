# OpenCart (Chrome extension)

Save products from any shop into one list: name, price, variants, quantity, store, details and picture. Works on product pages and whole carts. Add tags, projects and notes, and share one list between several computers through your own Notion database.

Working name. Not related to the OpenCart e-commerce platform (opencart.com).

**Early version.** Sharing through Notion has been tested against a simulated Notion only. Try it on a new, empty database first. OpenCart never buys, checks out or pays.

| Shop | Product page | Cart page |
|---|---|---|
| Shopee TH, AliExpress, HomePro | yes | yes |
| Thaiwatsadu | yes | untested |
| Any other shop | general reader; check the values | no |

## Install

Download **OpenCart.zip** from [Releases](https://github.com/kpkrisnop/opencart-extension/releases) and follow [docs/install.md](docs/install.md). Connecting Notion: [docs/notion.md](docs/notion.md).

## Change it with an AI agent

Each shop is one JSON file in `adapters/`, so an agent can fix a shop or add a new one. The skill tells it how:

```sh
npx skills add kpkrisnop/opencart-extension
```

Then ask your agent, for example: *"Use the opencart-adapter skill. OpenCart reads the wrong price on this shop: <link>"* or *"Add support for <shop>"*. It needs Node.js and git. The skill explains how to get the code, build it, and load your own version without losing your list.

For a page that needs a login, such as a cart, open it yourself and click **Report extraction** in OpenCart. It saves the page to your Downloads for the agent. Check it for personal data before you share it with anyone.

## For developers

```sh
npm install
npm run zip:share      # .output-fixed-id/chrome-mv3 and OpenCart.zip
npm run typecheck && npm test
```

- `src/lib/` reading engine, data model, local store. `src/entrypoints/` popup, list, side panel, settings. `src/ui/` shared UI. `src/sinks/` Notion sync.
- `adapters/` one JSON per shop. Format: [docs/adapters.md](docs/adapters.md).
- `fixtures/<site>/` saved pages with their true values. **None are included here**, because they are copies of shop pages, so the tests that need them are left out too. Make your own with `node cli/opencart.mjs snapshot` or **Report extraction**.

No license has been chosen yet.
