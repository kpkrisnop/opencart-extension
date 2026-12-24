import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ItemSchema, STATUSES } from '../src/lib/schema';
import { FIELDS, ITEM_ID, merge, PROPERTIES, readPage, typeOf } from '../src/sinks/rows';

// skills/opencart-list/SKILL.md is followed by agents that never see this code, so what it says about rows is checked here.
const skill = readFileSync('skills/opencart-list/SKILL.md', 'utf8');
const columns = [ITEM_ID, ...FIELDS.map((f) => f.column)];
const table = skill.split('\n').filter((l) => l.startsWith('| `')).map((l) => l.split('|').map((c) => c.trim()));
const ticked = (s: string) => [...s.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);

const ID = '3f0c1c1e-8a52-4a55-9d0f-6f3b8f1f2a77';
const example = { ...JSON.parse(skill.match(/```json\n([\s\S]+?)```/)![1]!), [ITEM_ID]: ID } as Record<string, string | number>;

/** The row as Notion's API shows it. */
function page(cells: Record<string, string | number | null>, edited: string) {
  const cell = (type: string, v: string | number | null) => ({ type, [type]:
    type === 'title' || type === 'rich_text' ? (v === null ? [] : [{ plain_text: v }])
    : type === 'select' ? (v === null ? null : { name: v })
    : type === 'date' ? (v === null ? null : { start: v })
    : type === 'multi_select' || type === 'files' ? [] : v });
  return readPage({ id: 'p1', created_time: '2026-12-24T08:00:00.000Z', last_edited_time: edited, in_trash: false,
    properties: Object.fromEntries(columns.map((c) => [c, cell(c === 'Name' ? 'title' : typeOf(PROPERTIES[c]!), cells[c] ?? null)])) });
}
const added = () => merge(undefined, undefined, page(example, '2026-12-24T08:00:00.000Z'), 'ds');

describe('skills/opencart-list', () => {
  it('describes every column of the code and no other', () => {
    expect(table.flatMap((r) => ticked(r[1]!)).sort()).toEqual([...columns].sort());
    expect(Object.keys(example).filter((c) => !columns.includes(c))).toEqual([]);
    const connector = [...skill.matchAll(/`(?:userDefined|date):([^:`]+)/g)].map((m) => m[1]);
    expect(connector.length).toBeGreaterThan(0);
    expect(connector.filter((c) => !columns.includes(c!))).toEqual([]);
    // Names of two words, such as `Price By`, in the text too.
    expect(ticked(skill.replace(/```[\s\S]+?```/g, '')).filter((t) => /^[A-Z][a-z]+ [A-Z][A-Za-z]+$/.test(t) && !columns.includes(t))).toEqual([]);
  });
  it('gives the statuses of the code', () => {
    expect(ticked(table.find((r) => r[1] === '`Status`')![2]!)).toEqual([...STATUSES]);
  });
  it('its new row becomes a valid item that no later save can be merged into by mistake', () => {
    const { item } = added();
    expect(ItemSchema.parse(item)).toEqual(item);
    expect(item).toMatchObject({ id: ID, productKey: ID, productId: 'unknown', name: example.Name, url: example.URL, site: example.Site, qty: example.Qty,
      price: example.Price, currency: example.Currency, priceBy: example['Added By'], addedBy: example['Added By'], status: example.Status, project: example.Project,
      capturedAt: '2026-12-24T08:00:00.000Z', createdAt: '2026-12-24T08:00:00.000Z' });
  });
  it.each([['Som · 990', 'Som'], [null, undefined]])('its price change with Price By %j is read as it says', (cell, by) => {
    const { item, row } = added();
    const next = merge(item, row, page({ ...example, Price: 990, 'Price By': cell, 'Original Price': null, 'Captured At': '2026-12-25' }, '2026-12-25T09:00:00.000Z'), 'ds').item;
    expect(ItemSchema.parse(next)).toEqual(next);
    expect(next).toMatchObject({ price: 990, originalPrice: null, capturedAt: '2026-12-25T00:00:00.000Z' });
    expect(next.priceBy).toBe(by);
    expect(next.priceHistory.map((p) => p.price)).toEqual([example.Price, 990]);
  });
  it('an emptied Name, Qty or Status is ignored; an emptied URL, Project or Price is not', () => {
    const { item, row } = added();
    const cells = { ...example, Name: null, URL: null, Qty: null, Status: null, Project: null, Price: null, 'Price By': null };
    const next = merge(item, row, page(cells, '2026-12-25T09:00:00.000Z'), 'ds').item;
    expect(next).toMatchObject({ name: item.name, qty: item.qty, status: item.status, url: '', project: null, price: null });
  });
  it('fits what Claude takes, and names no real Notion page', () => {
    const [, name, description] = skill.match(/^---\nname: (.+)\ndescription: (.+)\n---\n/)!;
    expect(name).toBe('opencart-list');
    expect(description!.length).toBeLessThanOrEqual(1024);
    expect(skill).not.toMatch(/notion\.(so|site|com)\/|[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-/i);
  });
});
