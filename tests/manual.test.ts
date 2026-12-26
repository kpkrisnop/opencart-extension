import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { STATUSES } from '../src/lib/schema';
import { STATUS_LABEL } from '../src/ui/logic';
import { TOPICS } from '../src/ui/manual-text';

/** Every text of a topic. */
const texts = (t: (typeof TOPICS)[number]) => t.body.flatMap((b) => (typeof b === 'string' ? [b] : b.flatMap(([term, text]) => [term, text])));
const all = TOPICS.flatMap(texts);
/** The code of every screen, without the manual itself. */
const code = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((f) => /\.(ts|html)$/.test(f) && !f.includes('manual')).map((f) => readFileSync(join('src', f), 'utf8')).join('\n');

describe('the texts of the manual', () => {
  it('each topic has an address of its own', () => {
    const ids = TOPICS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z]+(-[a-z]+)*$/);
  });
  it('what is bold stands on a screen, in the same words', () => {
    const bold = all.flatMap((t) => { const parts = t.split('**'); expect(parts.length % 2, t).toBe(1); return parts.filter((_, i) => i % 2); });
    expect(bold.length).toBeGreaterThan(20);
    // Put together from a status, or from a number.
    const made = [...STATUSES.map((s) => 'Save as ' + STATUS_LABEL[s]), '×0'];
    for (const b of bold) expect(made.includes(b) || code.includes(b), b).toBe(true);
  });
  it('the buttons of To sort have the names they have there', () => {
    const page = readFileSync('src/ui/to-sort.ts', 'utf8');
    for (const b of TOPICS.find((t) => t.id === 'to-sort')!.body) if (typeof b !== 'string') for (const [name] of b) expect(page).toContain(name);
  });
  it('explains every status under its own name and sign', () => {
    const pairs = TOPICS.find((t) => t.id === 'status')!.body.flatMap((b) => (typeof b === 'string' ? [] : b));
    expect(pairs.map(([name, , sign]) => [name, sign])).toEqual(STATUSES.map((s) => [STATUS_LABEL[s], s]));
  });
  it('has no dashes as punctuation and only straight quotes (DESIGN.md)', () => {
    for (const t of all) expect(t).not.toMatch(/[\u2013\u2014\u2018\u2019\u201c\u201d]| - /);
  });
});
