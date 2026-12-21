import { z } from 'zod';

/** Fields an adapter (or the generic extractor) can fill. */
export const FIELD_NAMES = [
  'name', 'price', 'currency', 'originalPrice', 'image', 'images', 'variants', 'specs', 'sku',
  'qty', 'seller', 'url', 'productId', 'description',
] as const;
export type FieldName = (typeof FIELD_NAMES)[number];

/** A transform is a named step ("price", "trim", ...) or a regex step: {re, to?, flags?}.
 *  Regex without "to" returns group 1 (or the whole match); with "to" returns "to" with $1..$n filled in. */
export const TransformSchema = z.union([
  z.enum(['trim', 'collapse', 'price', 'number', 'int', 'abs-url', 'strip-query', 'lower', 'upper', 'first-line', 'decode-uri']),
  z.object({ re: z.string(), to: z.string().optional(), flags: z.string().optional() }).strict(),
]);

export const SourceSchema = z
  .object({
    from: z.enum(['css', 'jsonld', 'meta', 'script-json', 'text-regex', 'url', 'const']),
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
    if (s.from === 'script-json') {
      need('path');
      if (!s.sel && !s.pattern) ctx.addIssue({ code: 'custom', message: 'script-json needs "sel" or "pattern"' });
    }
    for (const k of ['pattern'] as const) {
      if (s[k]) try { new RegExp(s[k]!, s.flags); } catch (e) { ctx.addIssue({ code: 'custom', message: `bad regex: ${e}` }); }
    }
  });

export const WaitForSchema = z.union([z.string(), z.object({ sel: z.string(), timeout: z.number().int().positive().optional() }).strict()]);

export const PageSchema = z
  .object({
    type: z.enum(['item', 'cart']),
    /** Regex tested against the full page URL. */
    match: z.string(),
    /** false = written without a real fixture; treat results with suspicion. */
    verified: z.boolean().optional(),
    /** Wait until this selector exists before extracting (SPAs). Default timeout 8000 ms. */
    waitFor: WaitForSchema.optional(),
    /** cart: selector for one row (one product line). */
    row: z.string().optional(),
    fields: z.partialRecord(z.enum(FIELD_NAMES), z.array(SourceSchema).min(1)),
    notes: z.string().optional(),
  })
  .strict()
  .superRefine((p, ctx) => {
    try { new RegExp(p.match); } catch (e) { ctx.addIssue({ code: 'custom', message: `bad match regex: ${e}` }); }
    for (const [f, sources] of Object.entries(p.fields))
      if (f !== 'variants' && f !== 'specs' && sources?.some((s) => s.pair)) ctx.addIssue({ code: 'custom', message: `"pair" works only in variants and specs, not in "${f}"` });
    if (p.type === 'cart' && !p.row) ctx.addIssue({ code: 'custom', message: 'cart page needs "row"' });
  });

export const AdapterSchema = z
  .object({
    $schema: z.string().optional(),
    site: z.string().min(1),
    version: z.number().int().min(1),
    notes: z.string().optional(),
    pages: z.array(PageSchema).min(1),
  })
  .strict();

export type Transform = z.infer<typeof TransformSchema>;
export type Source = z.infer<typeof SourceSchema>;
export type Page = z.infer<typeof PageSchema>;
export type Adapter = z.infer<typeof AdapterSchema>;

export function parseAdapter(json: unknown): Adapter {
  return AdapterSchema.parse(json);
}
