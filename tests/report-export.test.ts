import { describe, expect, it } from 'vitest';
import { toCSV } from '../src/lib/export';
import { emptyExtracted } from '../src/lib/extracted';
import { toItem } from '../src/lib/merge';
import { redactText, sanitizedHtml } from '../src/lib/report';

describe('report sanitizer', () => {
  it('drops scripts but keeps JSON data, clears inputs, redacts email/phone', () => {
    document.documentElement.innerHTML = `<head><script>track()</script><script type="application/ld+json">{"a":1}</script><style>x{}</style></head>
      <body><input type="email" value="me@x.com"><input class="qty" name="qty" value="2"><div class="ship-address">12 Road</div><p>call 081-234-5678 or a.b@c.co</p></body>`;
    const out = sanitizedHtml(document);
    expect(out).not.toContain('track()');
    expect(out).toContain('{"a":1}');
    expect(out).not.toContain('me@x.com');
    expect(out).toContain('value="2"');
    expect(out).not.toContain('12 Road');
    expect(out).not.toMatch(/081|a\.b@c/);
    expect(redactText('price 1,234.56 id 1005003299332198')).toBe('price 1,234.56 id 1005003299332198');
  });
});

describe('export', () => {
  const item = toItem({ ...emptyExtracted(), name: 'A, "quoted"\nname', price: 5, url: 'https://x', productId: '1', qty: 1 }, { site: 's', capturedFrom: 'item', adapterVersion: null, tags: ['a', 'b'] });
  it('CSV escapes quotes, commas and newlines', () => {
    const csv = toCSV([item]);
    expect(csv.split('\r\n')[0]).toMatch(/^\ufeffid,site,name/);
    expect(csv).toContain('"A, ""quoted""\nname"');
    expect(csv).toContain('a; b');
    const named = toCSV([{ ...item, priceBy: '=Som' }]).split('\r\n');
    expect(named[0]).toMatch(/,priceBy$/);
    expect(named.at(-1)).toMatch(/,'=Som$/);
  });
});
