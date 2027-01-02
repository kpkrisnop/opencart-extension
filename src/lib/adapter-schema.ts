import { z } from 'zod';

/** Fields an adapter (or the generic extractor) can fill. */
export const FIELD_NAMES = [
  'name', 'price', 'currency', 'originalPrice', 'image', 'images', 'variants', 'specs', 'sku',
  'qty', 'seller', 'url', 'productId', 'description', 'orderId', 'orderSeen', 'orderStatus',
] as const;
export type FieldName = (typeof FIELD_NAMES)[number];
const ORDER_FIELDS: FieldName[] = ['orderId', 'orderSeen', 'orderStatus'];

/** A transform is a named step ("price", "trim", ...) or a regex step: {re, to?, flags?}.
 *  Regex without "to" returns group 1 (or the whole match); with "to" returns "to" with $1..$n filled in. */
export const TransformSchema = z.union([
  z.enum(['trim', 'collapse', 'price', 'number', 'int', 'abs-url', 'strip-query', 'lower', 'upper', 'first-line', 'decode-uri']),
  z.object({ re: z.string(), to: z.string().optional(), flags: z.string().optional() }).strict().superRefine((t, ctx) => {
    try { new RegExp(t.re, t.flags); } catch (e) { ctx.addIssue({ code: 'custom', message: `bad regex: ${e}` }); }
  }),
]);

export const SourceSchema = z
  .object({
    from: z.enum(['css', 'jsonld', 'meta', 'script-json', 'text-regex', 'url', 'const', 'page-data']),
    /** css / text-regex / script-json: CSS selector (relative to the row in cart mode). Omit in css to use the row itself. */
    sel: z.string().optional(),
    /** css: attribute to read instead of text. href/src are resolved to absolute URLs. */
    attr: z.string().optional(),
    /** css: read every match and join them (or keep the array for "images"). */
    all: z.boolean().optional(),
    join: z.string().optional(),
    /** css: first climb from the row to its closest ancestor matching this selector, then apply sel there (e.g. the shop group around a cart row). */
    closest: z.string().optional(),
    /** css, only for "variants" and "specs": each match is one entry; label and value are selectors inside it. No value = the match itself, no label = no name.
     *  An element is read as: labelAttr/valueAttr if given and present, else its text, else its aria-label, title or image alt. Matches without a value are skipped. */
    pair: z.object({ label: z.string().optional(), value: z.string().optional(), labelAttr: z.string().optional(), valueAttr: z.string().optional() }).strict().optional(),
    /** price / originalPrice on a cart page: the shop shows the total of the line, so divide it by the row's qty. Without a qty the source gives nothing. */
    perQty: z.boolean().optional(),
    /** jsonld / script-json: dot path, e.g. "offers.price" or "props.pageProps.product[0].name". Arrays without an index take the first element. */
    path: z.string().optional(),
    /** jsonld: @type to look for (default "Product"). */
    type: z.string().optional(),
    /** meta: property/name/itemprop, e.g. "og:title". */
    name: z.string().optional(),
    /** text-regex / url / script-json: regular expression. script-json uses group 1 as the JSON text. */
    pattern: z.string().optional(),
    group: z.number().int().min(0).optional(),
    flags: z.string().optional(),
    /** page-data: names from the page's "data". Several are joined with "join" (default "."). When one is missing, the source gives nothing. */
    keys: z.array(z.string()).min(1).optional(),
    /** const: literal value. */
    value: z.union([z.string(), z.number()]).optional(),
    transform: z.array(TransformSchema).optional(),
  })
  .strict()
  .superRefine((s, ctx) => {
    const need = (k: keyof typeof s) => s[k] === undefined && ctx.addIssue({ code: 'custom', message: `from "${s.from}" needs "${k}"` });
    if (s.from === 'jsonld') need('path');
    if (s.from === 'meta') need('name');
    if (s.from === 'text-regex') need('pattern');
    if (s.from === 'const') need('value');
    if (s.from === 'page-data') need('keys');
    if (s.from === 'script-json') {
      need('path');
      if (!s.sel && !s.pattern) ctx.addIssue({ code: 'custom', message: 'script-json needs "sel" or "pattern"' });
    }
    for (const k of ['pattern'] as const) {
      if (s[k]) try { new RegExp(s[k]!, s.flags); } catch (e) { ctx.addIssue({ code: 'custom', message: `bad regex: ${e}` }); }
    }
  });

export const WaitForSchema = z.union([z.string(), z.object({ sel: z.string(), timeout: z.number().int().positive().optional() }).strict()]);

/** What to read from the memory of a page made with React, see page-data.ts. Only the named values are read. */
export const PageDataSchema = z
  .object({
    /** The element in a row where the climb starts. */
    start: z.string(),
    /** Each is taken from the nearest component above it in which every path gives a text or a number. */
    take: z.array(z.object({
      /** The property of the component that holds the paths. Without it: the component's properties, or any one of them. */
      prop: z.string().optional(),
      /** Our name -> dot path. */
      read: z.record(z.string(), z.string()),
    }).strict()).min(1).max(5),
  })
  .strict();

export const PageSchema = z
  .object({
    type: z.enum(['item', 'cart', 'orders']),
    /** Regex tested against the full page URL, only on pages of the adapter's own site. */
    match: z.string(),
    /** false = written without a real fixture; treat results with suspicion. */
    verified: z.boolean().optional(),
    /** Wait until this selector exists before extracting (SPAs). Default timeout 8000 ms. */
    waitFor: WaitForSchema.optional(),
    /** cart, orders: selector for one row (one product line). */
    row: z.string().optional(),
    data: PageDataSchema.optional(),
    /** orders: regular expressions for orderStatus. leaveOut: cancelled, refunded and unpaid orders, whose rows are dropped. done: the order has arrived. */
    status: z.object({ leaveOut: z.string(), done: z.string() }).strict().optional(),
    fields: z.partialRecord(z.enum(FIELD_NAMES), z.array(SourceSchema).min(1)),
    notes: z.string().optional(),
  })
  .strict()
  .superRefine((p, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
    for (const [k, re] of Object.entries({ match: p.match, ...p.status })) try { new RegExp(re); } catch (e) { issue(`bad ${k} regex: ${e}`); }
    for (const [f, sources] of Object.entries(p.fields))
      if (f !== 'variants' && f !== 'specs' && sources?.some((s) => s.pair)) ctx.addIssue({ code: 'custom', message: `"pair" works only in variants and specs, not in "${f}"` });
    for (const [f, sources] of Object.entries(p.fields))
      if (sources?.some((s) => s.perQty) && (p.type === 'item' || (f !== 'price' && f !== 'originalPrice') || !p.fields.qty)) ctx.addIssue({ code: 'custom', message: `"perQty" works only in price and originalPrice of a cart or orders page that also reads qty, not in "${f}"` });
    if (p.type !== 'item' && !p.row) issue(`${p.type} page needs "row"`);
    const names = new Set(p.data?.take.flatMap((t) => Object.keys(t.read)));
    for (const [f, sources] of Object.entries(p.fields))
      for (const k of sources?.flatMap((s) => (s.from === 'page-data' ? (s.keys ?? []) : [])) ?? []) if (!names.has(k)) issue(`"${f}" reads "${k}", which "data" does not take`);
    if (p.type !== 'orders') {
      if (p.data || p.status) issue('"data" and "status" work only on an orders page');
      for (const f of ORDER_FIELDS) if (p.fields[f]) issue(`"${f}" works only on an orders page`);
      return;
    }
    // Without these an order would be recorded twice, or a cancelled one taken as bought.
    for (const f of ['name', 'qty', 'orderId', 'orderStatus'] as const) if (!p.fields[f]) issue(`orders page needs the field "${f}"`);
    if (!p.status) issue('orders page needs "status"');
    if (p.data && !names.has('name')) issue('"data" needs "name", to see that it belongs to the row');
  });

/** The shop's domain in small letters. The adapter works there and on its subdomains, so a shared ending such as "co.th" is refused: it would be every shop. */
export const SiteSchema = z.string().max(100).regex(/^(?!(?:ac|co|com|edu|go|gov|in|net|or|org)\.[a-z]{2}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'not the domain of one shop, in small letters');
/** Capped, so that there is always room above a wrong version. */
export const VersionSchema = z.number().int().min(1).max(1_000_000);

export const AdapterSchema = z
  .object({
    $schema: z.string().optional(),
    site: SiteSchema,
    version: VersionSchema,
    notes: z.string().optional(),
    /** The shop gives every choice (size, colour) its own productId. The variants are then left out of the product key, so an item page that names the size and a cart that does not are the same product. */
    idPerVariant: z.boolean().optional(),
    /** "site" is shop software, not one shop: its shops have subdomains or domains of their own. The program knows which pages are made with it (PLATFORMS in
     *  engine.ts), so an adapter still cannot name other domains. Each shop is a site of its own, because product numbers repeat between shops. */
    platform: z.literal(true).optional(),
    pages: z.array(PageSchema).min(1),
  })
  .strict()
  .refine((a) => !(a.platform && a.idPerVariant), '"idPerVariant" does not work with "platform"');

export type Transform = z.infer<typeof TransformSchema>;
export type Source = z.infer<typeof SourceSchema>;
export type Page = z.infer<typeof PageSchema>;
export type PageData = z.infer<typeof PageDataSchema>;
export type Adapter = z.infer<typeof AdapterSchema>;

export function parseAdapter(json: unknown): Adapter {
  return AdapterSchema.parse(json);
}
