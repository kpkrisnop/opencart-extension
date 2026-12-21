import type { Variant } from './schema';

/** The one way to show a variant list: "Size: M, Color: Red", or "" when there is none. Product keys are built from this text, so its format is fixed. */
export const variantText = (vs: Variant[]) => vs.map((v) => (v.name ? `${v.name}: ${v.value}` : v.value)).join(', ');

const NAMED = /^([^:：]{1,40}?)\s*[:：]\s+(\S.*)$/s;

/** Text to a variant list. It is split only when every part has its own "Name: value"; anything else ("2.1*1.7 mm,50 cm") stays one entry, word for word. */
export function parseVariants(text: string | null | undefined): Variant[] {
  if (!text?.trim()) return [];
  const parts = text.trim().split(/\s*,\s*|\s+\/\s+/).map((p) => p.match(NAMED));
  return parts.every((m) => m) ? parts.map((m) => ({ name: m![1]!.trim(), value: m![2]! })) : [{ name: null, value: text }];
}
