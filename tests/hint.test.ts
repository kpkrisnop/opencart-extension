import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HINTS } from '../src/ui/hint-text';

const all = Object.entries(HINTS), code = ['src/ui/to-sort.ts', 'src/entrypoints/popup/main.ts'].map((f) => readFileSync(f, 'utf8')).join('\n');

describe('the texts of the hints', () => {
  it('are one or two short sentences, with straight quotes and no dashes as punctuation (DESIGN.md)', () => {
    for (const [id, t] of all) {
      expect(t.split(/\.(?: |$)/).filter(Boolean).length, id).toBeLessThanOrEqual(2);
      expect(t.length, id).toBeLessThanOrEqual(150);
      expect(t, id).toMatch(/^[A-Z].*\.$/);
      expect(t, id).not.toMatch(/[\u2013\u2014\u2018\u2019\u201c\u201d]| - /);
    }
  });
  it('are all in use', () => {
    for (const [id] of all) expect(code.includes(`'${id}'`) || (id.startsWith('undo-') && code.includes('`undo-${state}`')), id).toBe(true);
  });
});
