import type { Transform } from './adapter-schema';

/** "฿1,234.50" -> 1234.5; "1.234,50" -> 1234.5; "" -> null. Takes the first number in the string; spaces count only as thousands separators. */
export function parsePrice(input: unknown): number | null {
  if (typeof input === 'number') return Number.isFinite(input) ? input : null;
  if (typeof input !== 'string') return null;
  const m = input.match(/-?\d{1,3}(?:\s\d{3})+(?!\d)(?:[.,]\d+)?|-?\d[\d.,]*/);
  if (!m) return null;
  let s = m[0].replace(/\s/g, '').replace(/[.,]$/, '');
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    // Whichever separator comes last is the decimal point.
    s = lastDot > lastComma ? s.replace(/,/g, '') : s.replace(/\./g, '').replace(',', '.');
  } else if (lastComma >= 0) {
    s = /^-?\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
  } else if (/^-?\d{1,3}(\.\d{3}){2,}$/.test(s)) {
    s = s.replace(/\./g, ''); // 1.234.567
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function applyTransform(value: string, t: Transform, baseUrl: string): string {
  if (typeof t === 'object') {
    const m = value.match(new RegExp(t.re, t.flags));
    if (!m) return '';
    if (t.to === undefined) return m[1] ?? m[0];
    return t.to.replace(/\$(\d)/g, (_, i) => m[Number(i)] ?? '');
  }
  switch (t) {
    case 'trim': return value.trim();
    case 'collapse': return value.replace(/\s+/g, ' ').trim();
    case 'price':
    case 'number': { const n = parsePrice(value); return n === null ? '' : String(n); }
    case 'int': { const n = parsePrice(value); return n === null ? '' : String(Math.trunc(n)); }
    case 'abs-url': try { return new URL(value, baseUrl).href; } catch { return value; }
    case 'strip-query': return value.replace(/[?#].*$/, '');
    case 'lower': return value.toLowerCase();
    case 'upper': return value.toUpperCase();
    case 'first-line': return (value.trim().split(/\n/)[0] ?? '').trim();
    case 'decode-uri': try { return decodeURIComponent(value); } catch { return value; }
  }
}
