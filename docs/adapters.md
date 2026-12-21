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

## Pages

- `type`: `item` (one product) or `cart` (one product per `row`).
- `match`: regex tested against the full page URL. First matching page of the first matching adapter wins.
- `row` (cart): selector for one product line. Field selectors are relative to the row. Rows with neither name nor url are dropped.
- `waitFor`: selector (or `{sel, timeout}`) to wait for before extracting. Use it on SPAs (Shopee, AliExpress).
- `verified`: set `false` when the page type was written without a real fixture. The popup shows "(unverified)".

## Fields

`name, price, currency, originalPrice, image, images, variants, specs, sku, qty, seller, url, productId, description`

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

**Product key:** a saved line has its own random id. Lines of the same product and choice share a `productKey`, `site:productId[:hash(variants)]`, which is how the popup sees that something is already on the list. It ignores variant names, case and spaces, so `Color: Atom Voice` (item page) and `Atom Voice` (cart row) match. Make `productId` identical on the item page and the cart row of the same product.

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

## Transforms

`"transform": [...]` runs in order on each string value:
`trim, collapse, price, number, int, abs-url, strip-query, lower, upper, first-line, decode-uri`, or a regex step `{"re": "...", "to"?: "...", "flags"?: "i"}`: without `to` returns group 1 (or the whole match, or `""` when no match), with `to` returns `to` with `$1..$9` filled in, e.g. `{"re": "-i\\.(\\d+)\\.(\\d+)", "to": "https://shopee.co.th/product/$1/$2"}`.

## Fixtures and tests

`fixtures/<site>/<name>.html` + `<name>.meta.json` (`{"url": ...}`, the URL the page had) + `<name>.expected.json` (`{field: {value, required}}`, an array of those for a cart).

`npm run test:adapter -- <site> [-v]` runs the adapter on every fixture of the site (jsdom, no waitFor) and compares: **required** fields must equal the expected value (expected null = must be empty); **optional** fields may be empty, but a value must equal the expected one (any value is allowed when expected is null). Strings compare after whitespace collapse; numbers within 0.005; urls after decodeURI. `variants` (`[{"name": "Size", "value": "M"}]`, name `null` for none) are compared entry by entry in order, and `specs` (`{"Weight": "1 kg"}`) name by name; each difference is reported on its own line.
