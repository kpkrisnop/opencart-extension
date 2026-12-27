import { z } from 'zod';

export const STATUSES = ['want', 'in-cart', 'bought', 'dropped'] as const;
export type Status = (typeof STATUSES)[number];

/** Stored as toISOString() writes it, because times are compared as text. */
const Time = z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'not a date').transform((s) => new Date(s).toISOString());
const Web = z.string().regex(/^https?:\/\//i, 'not an http(s) link');

export const PricePointSchema = z.object({ price: z.number(), currency: z.string().nullable().optional(), at: Time, /** Who saw it. Missing: unknown. */ by: z.string().optional() });
/** name: the group ("Size"), or null for a combined choice the shop shows as one text ("0.6 mm,50 cm"). */
export const VariantSchema = z.object({ name: z.string().nullable(), value: z.string() });
export type Variant = z.infer<typeof VariantSchema>;

/** One line on the list. Also checks imported files, so every item the extension can store must pass. */
export const ItemSchema = z.object({
  /** Opaque line id: a random UUID, or the V1 id for items saved by V1. Never read meaning into it. */
  id: z.string().min(1),
  /** site:productId[:hash of the variants]. Lines of the same choice of the same product share it. */
  productKey: z.string().min(1),
  site: z.string(),
  productId: z.string(),
  /** Empty when the page gave no link. */
  url: Web.or(z.literal('')),
  name: z.string(),
  images: z.array(Web),
  price: z.number().nullable(),
  currency: z.string().nullable(),
  originalPrice: z.number().nullable(),
  variants: z.array(VariantSchema),
  /** The shop's own code for this choice. */
  sku: z.string().nullable(),
  qty: z.number(),
  seller: z.string().nullable(),
  description: z.string().nullable(),
  specs: z.record(z.string(), z.string()),
  capturedFrom: z.enum(['item', 'cart', 'listing']),
  capturedAt: Time,
  createdAt: Time,
  updatedAt: Time,
  priceHistory: z.array(PricePointSchema),
  tags: z.array(z.string()),
  project: z.string().nullable(),
  status: z.enum(STATUSES),
  notes: z.string(),
  /** Not used any more. Kept, so that old lines and backups are read as they are, and versions up to 1.7.0 can read a new backup. */
  aliases: z.array(z.string()),
  adapterVersion: z.string().nullable(),
  /** Who saved the line first. Lines from before this setting, or saved without a name, have none. */
  addedBy: z.string().optional(),
  /** Who captured the current price. Missing: unknown. */
  priceBy: z.string().optional(),
  /** The shop's orders this line was bought with, and how many each had, so that a page of orders can say what was saved before. Kept on this computer
   *  and in JSON backups only: another computer, or a line that comes back from Notion, does not know them. */
  orders: z.array(z.object({ id: z.string(), qty: z.number() })).optional(),
});
export type Item = z.infer<typeof ItemSchema>;
export type PricePoint = z.infer<typeof PricePointSchema>;
