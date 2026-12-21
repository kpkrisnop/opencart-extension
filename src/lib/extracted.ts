import type { Variant } from './schema';

/** What extraction returns for one product, before it becomes a stored Item. */
export interface Extracted {
  name: string | null;
  price: number | null;
  currency: string | null;
  originalPrice: number | null;
  image: string | null;
  images: string[];
  /** One entry per group the shopper chose; a combined choice is one entry with name null. */
  variants: Variant[];
  specs: Record<string, string>;
  sku: string | null;
  /** null when the page does not show one: the popup asks, nothing invents 1. */
  qty: number | null;
  seller: string | null;
  url: string | null;
  productId: string | null;
  description: string | null;
}

export const emptyExtracted = (): Extracted => ({
  name: null, price: null, currency: null, originalPrice: null, image: null, images: [],
  variants: [], specs: {}, sku: null, qty: null, seller: null, url: null, productId: null, description: null,
});

export const REQUIRED_FIELDS = ['name', 'price', 'url'] as const;
