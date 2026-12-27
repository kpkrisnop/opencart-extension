---
name: opencart-adapter
description: Add or fix an OpenCart site adapter (declarative JSON that extracts product name, price, variants, specs and qty from a shop's item and cart pages). Use when OpenCart extracts wrong or empty fields on a shop, when a "Report a problem" file from ~/Downloads/opencart-reports needs handling or when adding support for a new shop. Works inside a checkout of the OpenCart repo, explains how to get one, and how to offer the fix to everyone.
---

# OpenCart adapters

An adapter is `adapters/<site>.json`: data run by a bundled engine, never code. Its tests are saved pages in `fixtures/<site>/`: `<name>.html`, `<name>.meta.json` (the page URL) and `<name>.expected.json` (the true values).

Read `docs/adapters.md` first: every source, transform and comparison rule is there.

## Get the code

Work in one permanent checkout, never inside the report folder (`~/Downloads/opencart-reports`). Not in a checkout? Use `~/opencart-extension`. If it is not there: `git clone https://github.com/kpkrisnop/opencart-extension ~/opencart-extension`, then `npm install` in it. If it is there, run `git pull` on `main` first: the shop may be fixed already. A new checkout has no saved pages in `fixtures/`: make one before you change an adapter.

## Build only to test before the merge

A fix that changes only an adapter needs no new program. Once it is merged, everyone gets it by itself, once a day while Chrome is open, or at once with **Settings > Shops > Update shops**. OpenCart 1.2.2 and older cannot do this: they need the newest OpenCart.zip once. Build only when the user wants to try it before that:

1. After the tests pass, run `npm run zip:share`. The build is `.output-fixed-id/chrome-mv3`. It has the same extension ID as the released zip, so the user's list and settings are kept.
2. The user loads it: ask them to **Export > JSON** first as a backup, then replace the files in the folder their Chrome uses with this build and press the round arrow at `chrome://extensions`. They must not click **Remove**: that deletes the list on that computer.

Never ask for the Notion key. The user types it into OpenCart's Settings.

## Commands (from the repo root; run `npm install` once; `snapshot` also needs `npx playwright install chromium`)

```sh
node cli/opencart.mjs validate <site>              # schema errors, with paths
node cli/opencart.mjs test <site> -v               # every fixture; exit 0 = green, or no fixtures at all
node cli/opencart.mjs new <site> <domain>          # skeleton adapter
node cli/opencart.mjs snapshot <site> <url> [name] # public page -> fixture (name defaults to item-1)
```

## Fix a site

1. Is there a new report? The popup writes `~/Downloads/opencart-reports/<domain>/<stamp>/` (e.g. `homepro.co.th`) with `item.*` or `cart.*` files. Move the three files to `fixtures/<site>/<name>.{html,meta.json,expected.json}` (e.g. `item-3`). Its expected.json is only what OpenCart read, never proof that it is right: correct it by hand from the HTML.
2. Run `validate`, then `test -v`. Each failure names the fixture, row and field.
3. For each failing field, find where the true value sits in the fixture (probe below), then edit that field's sources in `adapters/<site>.json`.
4. Repeat until `test -v` is green for **all** fixtures of the site and shows no `note: ... extra value` line. Such a line means that expected.json lacks a true value, or that the adapter reads a wrong one.
5. If this was the first fixture for a page type, remove its `"verified": false`. `test` must not print `UNVERIFIED` for a page type that has a fixture.
6. Raise `version` by exactly 1 above the one on `main`, run `npm run gen:index`, then `npm test`. In a public checkout `npm test` does not read your fixtures, so it cannot replace steps 4 and 5.
7. Do "Before you finish" below.

Fix the adapter, not the test: change expected.json only when it contradicts what the page itself shows.

## Add a site

1. `new <site> <domain>` (`<site>` in small letters, digits and `-`), then `snapshot` one item page with variants (`item-1`) and one without (pass the name `item-2`). `snapshot` exits 1 after writing the files when its privacy check finds something: remove that by hand. Correct each expected.json by hand.
2. A cart page needs a logged-in browser: ask the user to open their cart and use **Report a problem**. Without that fixture, write the cart page from what you know and set `"verified": false`.
3. Fix `match` for each page type, then follow "Fix a site" from step 2.
4. `productId` must be identical on the item page and the cart row, or OpenCart cannot tell that both are the same product. If the cart does not show the chosen size, read `idPerVariant` in `docs/adapters.md`.

## Before you finish

Green tests only prove that the adapter agrees with expected.json. Show the user a table with **every** row of the page: name, price for one piece, full price, quantity and product ID, as the adapter reads them now. Ask them to compare it with their screen, and wait for the answer. A difference means expected.json is wrong too: correct it and fix the adapter again.

## Offer the fix to everyone

A pull request is public. Show the user the files and the text, and send it only after they say yes.

- **With a GitHub account:** from an up-to-date `main`, make a branch, then `gh repo fork --remote`. Commit only `adapters/<site>.json` and `adapters/index.json` (made by `npm run gen:index`), adding them by name. Never add `fixtures/` or report files: they can hold personal data, and the checks refuse them. Push the branch, run `gh pr create` and fill in `.github/pull_request_template.md` with the table the user checked.
- **Without one:** the user sends the one file `adapters/<site>.json` to the owner, the person who gave them OpenCart, and says which shop and what was wrong. Not the report.

## Find a value in a fixture

Fixtures can exceed 1 MB: probe, do not read them whole.

```sh
node -e '
const {JSDOM,VirtualConsole}=require("jsdom");const [f,t]=process.argv.slice(1);
const d=new JSDOM(require("fs").readFileSync(f,"utf8"),{virtualConsole:new VirtualConsole()}).window.document;
for(const e of [...d.querySelectorAll("*")].filter(e=>e.textContent.includes(t)&&![...e.children].some(c=>c.textContent.includes(t))).slice(0,8)){
  const p=[];for(let n=e;n&&p.length<6;n=n.parentElement)p.push(n.tagName.toLowerCase()+(n.id?"#"+n.id:"")+[...n.classList].slice(0,3).map(c=>"."+c).join(""));
  console.log(JSON.stringify(e.textContent.trim().slice(0,80)),"\n   ",p.join(" < "));}
' fixtures/<site>/item-1.html "1,234"
```

Prefer, in this order: URL pattern, JSON-LD, meta tags, data/aria attributes, readable class names, structure. Hashed class names change with each deploy: match the stable part (`[class*="price--current"]`). Give important fields a second source.

Do not read `__NEXT_DATA__` or other page-state scripts, not even as a fallback. They describe the first page loaded and keep that product when the shopper moves to another one without a reload, so the wrong product is saved with no warning.

## Common traps

- On shops that change page without a reload, JSON-LD, canonical and meta tags can also stay behind. Fixtures from `snapshot` are fresh loads and never show this. To check, ask the user to open one product, click through to another and use **Report a problem**; every value must belong to the product in the URL.
- JSON-LD can hold another language, a shortened name or another variant's price. Compare it with the visible page.
- The first price in a block is often the crossed-out one. `price` is what the shopper pays for one piece, `originalPrice` the full price.
- A cart row often shows the total of the line (รวม, "Subtotal"). With quantity 1 it looks like the unit price. Mark such a source `"perQty": true`.
- `variants` holds only what is chosen, one entry per option group: point `pair.value` at the selected option, never at the group.
- An empty `qty` is not 1. Read the quantity box; if a report saved it empty, leave `qty` out of expected.json and say so in meta.json.
- Recommendations and mini-carts repeat product markup: scope the selector.
- A field whose sources are missing or all empty is filled by the generic extractor on item pages, so a wrong value can mean the field needs its own source, or a better one.
- Single-page apps need `waitFor`; the tests skip it, so check that its selector exists in the fixture.

## Hard rules

- Never automate shopee.co.th, and stop on any site that shows a captcha or block page (`snapshot` exits 3). Never solve or work around one.
- Never log in, change a cart, or click buy, checkout or pay.
- Fixtures stay on this computer: never commit them in a checkout of the public repo. Before one goes anywhere else, run `npm run privacy`. It knows only the names listed in `.privacy-terms` (one per line, not committed) and no addresses, so also read the visible text, attributes and JSON values yourself: reviewers, searches, viewed products, the chosen branch or province.

