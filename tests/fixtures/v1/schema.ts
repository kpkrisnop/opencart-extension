// Frozen copy of the V1 code (git e52a819) for the migration tests. Do not update it.
import { z } from 'zod';

export const STATUSES = ['want', 'in-cart', 'bought', 'dropped'] as const;
export type Status = (typeof STATUSES)[number];

export const PricePointSchema = z.object({ price: z.number(), currency: z.string().nullable().optional(), at: z.string() });

export const ItemSchema = z.object({
  /** site:productId[:variantKey] */
  id: z.string(),
  site: z.string(),
  productId: z.string(),
  url: z.string(),
  name: z.string(),
  images: z.array(z.string()),
  price: z.number().nullable(),
  currency: z.string().nullable(),
  originalPrice: z.number().nullable(),
  variant: z.object({ label: z.string().nullable(), sku: z.string().nullable() }),
  qty: z.number(),
  seller: z.string().nullable(),
  description: z.string().nullable(),
  specs: z.record(z.string(), z.string()),
  capturedFrom: z.enum(['item', 'cart', 'listing']),
  capturedAt: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  priceHistory: z.array(PricePointSchema),
  tags: z.array(z.string()),
  project: z.string().nullable(),
  status: z.enum(STATUSES),
  notes: z.string(),
  adapterVersion: z.string().nullable(),
});
export type Item = z.infer<typeof ItemSchema>;
export type PricePoint = z.infer<typeof PricePointSchema>;