import type { Item } from './schema';
import { variantText } from './variants';

export const toJSON = (items: Item[]) => JSON.stringify(items, null, 2);

const COLUMNS = ['id', 'site', 'name', 'variant', 'qty', 'price', 'currency', 'originalPrice', 'url', 'tags', 'project', 'status', 'notes', 'seller', 'capturedAt', 'updatedAt', 'priceBy'] as const;

function cell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  // Names and sellers come from shop pages: a leading quote stops a spreadsheet from running them as a formula.
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function toCSV(items: Item[]): string {
  const rows = items.map((it) =>
    COLUMNS.map((c) => cell(c === 'variant' ? variantText(it.variants) : c === 'tags' ? it.tags.join('; ') : (it as any)[c])).join(','),
  );
  // BOM so Excel opens Thai text as UTF-8.
  return '\ufeff' + [COLUMNS.join(','), ...rows].join('\r\n');
}

/** "opencart-Private-2026-12-23.csv", and without the name when there is one list. A name can hold what no file name may. */
export function exportName(list: string | false | undefined, type: 'csv' | 'json') {
  const name = (list || '').replace(/[\s\p{C}\\/:*?"<>|~.-]+/gu, '-').replace(/^-|-$/g, '');
  return ['opencart', name, new Date().toISOString().slice(0, 10)].filter(Boolean).join('-') + '.' + type;
}

/** Trigger a file download from an extension page. */
export function downloadText(filename: string, text: string, type: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
