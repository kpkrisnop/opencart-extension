# Adapter format

One JSON file per site in `adapters/<site>.json`. Adapters are **data**, run by the bundled engine (`src/lib/engine.ts`); MV3 forbids remote code. The zod schema is `src/lib/adapter-schema.ts`; its JSON Schema is `adapters/schema.json` (`npm run gen:schema`). File name = fixture folder name (`adapters/homepro.json` <-> `fixtures/homepro/`).

```json
{
  "site": "homepro.co.th",
  "version": 1,
  "pages": [
    { "type": "item", "match": "^https://www\\.homepro\\.co\\.th/p/(\\d+)",
      "waitFor": { "sel": ".price", "timeout": 8000 },
      "fields": {
        "name": [{ "from": "css", "sel": ".prd-name h1" }, { "from": "meta", "name": "og:title" }],
        "price": [{ "from": "jsonld", "path": "offers.price" }]
      } },
    { "type": "cart", "match": "^https://www\\.homepro\\.co\\.th/cart", "row": "table.cart-row",
      "fields": { "name": [{ "from": "css", "sel": "a.title" }], "qty": [{ "from": "css", "sel": "input", "attr": "value" }] } }
  ]
}
```

## Versions and updates

- Raise `version` by one with every change (at most 1,000,000), then run `npm run gen:index`. It writes `adapters/index.json` (file, site and version of every adapter); a unit test fails when that file is old.
- OpenCart downloads the index from `main` of the public repository once a day and on **Settings > Shops > Update shops**, and then only the files with a higher version than the one in use. Per shop the highest valid version is used; the one that came with the program wins a tie.
- File names: small letters, digits and `-`, then `.json`, at most 200,000 bytes. `site` is the shop's own domain in small letters, not a shared ending such as `co.th`. `site` and `version` in the file must be the same as in the index.
- A file that fails the schema is refused and the old version stays in use. If it uses an option, source, field or transform the installed program does not know, Settings shows "Update OpenCart to use the newest version". So release the program first, then the adapter that needs it.
- To take back a bad version, publish the old content again with a higher version. Removing an adapter from the index does not remove it from computers that have it.
- An adapter that stops with an error on a page (a bad selector, for example) is skipped there: the one that came with the program reads the page, else the general reader, and the popup says so. `npm run test:adapter` and `opencart validate` refuse bad selectors.

## Pages

- `type`: `item` (one product), `cart` (one product per `row`) or `orders` (one bought product per `row`, see Orders).
- `match`: regex tested against the full page URL, but only on `site` and its subdomains. It cannot name another domain. First matching page of the first matching adapter wins.
- `row` (cart, orders): selector for one product line. Field selectors are relative to the row. Rows with neither name nor url are dropped.
- `waitFor`: selector (or `{sel, timeout}`) to wait for before extracting. Use it on SPAs (Shopee, AliExpress).
- `verified`: set `false` when the page type was written without a real fixture. The popup shows "(unverified)".

## Fields

`name, price, currency, originalPrice, image, images, variants, specs, sku, qty, seller, url, productId, description`, and on a page of orders `orderId, orderSeen, orderStatus`

An address in `image`, `images` or `url` must be on the shop's own domain, or on a host that stands in the value the source read. Any other address is dropped, so that an adapter cannot send page data elsewhere.

Each field is a list of sources; **the first source that yields a non-empty value wins**. `price`, `originalPrice` and `qty` are parsed as numbers (`"฿1,234.50"` -> 1234.5); a value that does not parse falls through to the next source.

**`variants` and `specs` are lists of name/value pairs.** Both read any source; there are two ways to say what an entry is:

- `pair` (css only): every match of `sel` is one entry, and `label`/`value` are selectors inside it. Use it for option groups and for specification tables. Leave out `value` to use the match itself, and `label` for an entry without a name.
- without `pair`: each text is one entry. `Color: Red, Size: M` is split because every part has its own name; anything else (`0.6 mm,50 cm`) stays one entry without a name, which is right for a cart that shows the whole choice as one text. Set `all` to read every match.

An element inside `pair` is read as `labelAttr`/`valueAttr` if given and present, else its text, else its `aria-label`, `title` or image `alt`, so a colour swatch works without extra keys. A colon after a name is dropped, entries without a value are skipped, and transforms run on the value. In `specs`, entries without a name are skipped and a name that occurs twice keeps both values.

```json
"variants": [{ "from": "css", "sel": ".option-group", "all": true, "pair": { "label": "h2", "value": "button.selected" } }],
"specs": [{ "from": "css", "sel": "table.spec tr", "all": true, "pair": { "label": "td:first-child", "value": "td + td" } }]
```

`tests/adapter-format.test.ts` holds a working `specs`, `description` and swatch source for every saved item page.

In item mode, fields the adapter leaves empty are filled by the generic extractor (JSON-LD Product, microdata, Open Graph, `<h1>`/title, canonical URL; quantity, variants, specs and store only where the page is clear). Then: `url` defaults to the page URL, `productId` to a hash of the url. `qty` has no default: when the page shows none, 0 or less it stays empty and the popup asks, so give `qty` a source on item pages too.

**Product key:** a saved line has its own random id. Lines of the same product and choice share a `productKey`, `site:productId[:hash(variants)]`, which says that they are the same product. A save never joins them. It ignores variant names, case and spaces, so `Color: Atom Voice` (item page) and `Atom Voice` (cart row) match. Make `productId` identical on the item page and the cart row of the same product.

**`"idPerVariant": true`** (beside `site`): the shop gives every size or colour its own `productId`, so the key is `site:productId` without the variants. Use it when the item page names the choice and the cart does not, and only when saved pages prove that different choices have different ids. Otherwise two sizes become one line. Lines already saved are corrected when the list opens and when a downloaded adapter changes this option, in both directions. Lines are never joined.

**`"platform": true`** (beside `site`): `site` is shop software such as LnwShop (เทพช็อป), not one shop. The adapter then also reads shops on their own domain. Which pages are made with it stands in the program (`PLATFORMS` in `src/lib/engine.ts`, one selector for each platform), so an adapter still cannot name other domains, and a new platform needs a new program. Each shop counts as its own site (`shop.example`, `name.lnwshop.com`), because product numbers repeat between shops. An adapter for a domain itself goes before a platform. Not together with `idPerVariant`. A program older than this option refuses the adapter: release the program first.

## Sources

| from | keys | reads |
|---|---|---|
| `css` | `sel`, `attr`?, `all`?, `join`?, `pair`? | text of the first match (or attribute; `href`/`src` become absolute). No `sel` = the row itself. `all` joins every match with `join` (default `" / "`), or keeps the list for `images`. `pair`: see Fields. `closest`: climb from the row to its nearest ancestor matching this selector first, then apply `sel` there (shop name in a group header above the rows). |
| `jsonld` | `path`, `type`? | JSON-LD node of `@type` (default `Product`, @graph searched). Path like `offers.price`; arrays without an index give their first element. `all` keeps a trailing array. |
| `meta` | `name` | `<meta property|name|itemprop=...>` content, e.g. `og:title`. |
| `script-json` | `path`, `sel` and/or `pattern` | JSON inside a script: `sel` picks it (`#product-data`); `pattern` regex group 1 extracts JSON text (searched in every script if no `sel`). Avoid page state such as `__NEXT_DATA__`: it keeps the first product when the shopper moves to another one without a reload. |
| `text-regex` | `pattern`, `sel`?, `group`?, `flags`? | regex over the text of `sel` (or the row/body). Group 1 by default. |
| `url` | `pattern`?, `group`? | page URL, or a regex group of it. |
| `const` | `value` | a literal (`"THB"`, `"HomePro"`). |
| `page-data` | `keys`, `join`? | orders only: values that the page's `data` took, joined with `join` (default `.`). Gives nothing when one of them is missing. |

**Line totals:** some carts show only the total of a line. Add `"perQty": true` to that `price` or `originalPrice` source and the number is divided by the row's `qty`. The page must read `qty`; when it is empty, the source gives nothing instead of the total.

## Orders

A page with everything that was bought. The popup shows its rows, and saves the ticked ones as Bought lines. The order number and the product tell whether a row was saved before (`src/lib/orders.ts`), so a wrong value there offers an order twice.

```json
{ "type": "orders", "match": "^https://shop\\.test/orders", "row": "li.order a .product",
  "data": { "start": "img", "take": [
    { "prop": "item", "read": { "name": "name", "itemId": "item_id" } },
    { "read": { "seen": "shipping.last_event" } } ] },
  "status": { "leaveOut": "cancelled|refunded", "done": "completed" },
  "fields": {
    "name": [{ "from": "css", "sel": ".title" }], "qty": [{ "from": "css", "sel": ".qty" }],
    "productId": [{ "from": "page-data", "keys": ["itemId"] }],
    "orderId": [{ "from": "css", "closest": "a", "attr": "href", "transform": [{ "re": "/order/(\\d+)" }] }],
    "orderSeen": [{ "from": "page-data", "keys": ["seen"] }],
    "orderStatus": [{ "from": "css", "closest": "li.order", "sel": ".status" }] } }
```

- Each **product** is one row, also when one order has several.
- `name`, `qty`, `orderId` and `orderStatus` are required, and so is `status`: two regular expressions, without regard to case, for the text of `orderStatus`. Rows that match `leaveOut` (orders that are cancelled, refunded or not paid yet) are dropped, and the popup says how many orders that were. `done` means that the order has arrived. For any other status the popup shows the shop's own word in the row.
- `orderSeen`: a time at or after the order was placed, such as the last delivery event: seconds or milliseconds since 1970, or a date. The popup does not use it now.
- **No id is made up here.** A row without `productId` can be saved, without a link to the shop, and the popup says so.

**`data`** is for a shop made with React that names the product only in the memory of the page. `start` is an element in the row. From there the reader (`src/lib/page-data.ts`) climbs through the components. Each entry of `take` is taken from the nearest one where **every** path in `read` gives a text or a number, so put a value that can be missing in an entry of its own. `prop` is the property of the component that holds the paths; without it the paths are tried in the properties themselves and in each one of them. It never climbs to an element that also holds a row with another link.

- Name only what is needed. The same objects can hold the name and phone of a person.
- `read` must have `name`. The page can change between the two reads, so the values of a row are used only when its link and name are still the same (a name may be cut with `...`). If `read` has `orderId`, that must agree as well.
- No path goes through an element of the page or its window: the row then has nothing from that entry.
- In a report the order numbers are replaced. It has none of this data, only `rowsWithoutProduct` in `orders.meta.json`.

A program older than this page type refuses the whole adapter and keeps its own version: release the program first.

## Transforms

`"transform": [...]` runs in order on each string value:
`trim, collapse, price, number, int, abs-url, strip-query, lower, upper, first-line, decode-uri`, or a regex step `{"re": "...", "to"?: "...", "flags"?: "i"}`: without `to` returns group 1 (or the whole match, or `""` when no match), with `to` returns `to` with `$1..$9` filled in, e.g. `{"re": "-i\\.(\\d+)\\.(\\d+)", "to": "https://shopee.co.th/product/$1/$2"}`.

## Fixtures and tests

`fixtures/<site>/<name>.html` + `<name>.meta.json` (`{"url": ...}`, the URL the page had) + `<name>.expected.json` (`{field: {value, required}}`, an array of those for a cart or orders). For a page with `data` also `<name>.data.json`: what the reader would give, `[{"link": ..., "values": {...}}]` with one entry for each row, also for rows that are left out. `link` is the `href` as it stands in the row.

`npm run test:adapter -- <site> [-v]` runs the adapter on every fixture of the site (jsdom, no waitFor) and compares: **required** fields must equal the expected value (expected null = must be empty); **optional** fields may be empty, but a value must equal the expected one (any value is allowed when expected is null). Strings compare after whitespace collapse; numbers within 0.005; urls after decodeURI. `variants` (`[{"name": "Size", "value": "M"}]`, name `null` for none) are compared entry by entry in order, and `specs` (`{"Weight": "1 kg"}`) name by name; each difference is reported on its own line.
