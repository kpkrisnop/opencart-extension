import type { Item } from './schema';
import { parseVariants } from './variants';

/** A V1 row as an item. Total on purpose: it runs inside the database upgrade, where a throw would lock the user out. The id stays, so Notion rows still match. */
export function fromV1(row: any): Item {
  const { variant, ...rest } = row;
  const label = variant?.label;
  return {
    ...rest,
    productKey: row.id,
    variants: label === null || label === undefined ? [] : parseVariants(String(label)),
    sku: variant?.sku ?? null,
    aliases: [],
  };
}
