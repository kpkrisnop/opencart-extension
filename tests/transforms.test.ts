import { describe, expect, it } from 'vitest';
import { applyTransform, parsePrice } from '../src/lib/transforms';

describe('parsePrice', () => {
  it.each([
    ['฿1,234.50', 1234.5], ['1.234,50 €', 1234.5], ['3,690', 3690], ['12,5', 12.5], ['THB 480.85', 480.85],
    ['1.234.567', 1234567], ['฿ 39', 39], ['', null], ['free', null], [42, 42],
  ])('%s -> %s', (input, out) => expect(parsePrice(input as any)).toBe(out));
});

describe('applyTransform', () => {
  const base = 'https://shop.test/a/b';
  it('named', () => {
    expect(applyTransform('  a \n  b ', 'collapse', base)).toBe('a b');
    expect(applyTransform('/x?y=1', 'abs-url', base)).toBe('https://shop.test/x?y=1');
    expect(applyTransform('https://a/x?y=1#z', 'strip-query', base)).toBe('https://a/x');
    expect(applyTransform('฿2,000.9', 'int', base)).toBe('2000');
    expect(applyTransform('l1\nl2', 'first-line', base)).toBe('l1');
  });
  it('regex with and without replacement', () => {
    expect(applyTransform('/item/123.html', { re: '/item/(\\d+)' }, base)).toBe('123');
    expect(applyTransform('abc-i.15.29?x', { re: '-i\\.(\\d+)\\.(\\d+)', to: 'https://shopee.co.th/product/$1/$2' }, base))
      .toBe('https://shopee.co.th/product/15/29');
    expect(applyTransform('nope', { re: '(\\d+)' }, base)).toBe('');
  });
});
