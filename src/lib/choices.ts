/** Tags and projects as named, coloured choices. The Notion side writes the colours, the pickers and chips read them. */
export const COLORS = ['default', 'gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'] as const;
export type Color = (typeof COLORS)[number];
export type ChoiceKind = 'tags' | 'projects';
/** Per kind: choiceKey(name) to the colour Notion gave that option. */
export type NotionColors = Record<ChoiceKind, Record<string, Color>>;

/** A name as Notion stores it: no commas, single spaces, at most 100 characters (never half an emoji). */
export function choiceName(s: string): string {
  const t = s.replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
  return (t.length > 100 && /[\uD800-\uDBFF]/.test(t[99]!) ? t.slice(0, 99) : t.slice(0, 100)).trim();
}
/** "Desk" and "desk" are one choice, as in Notion. */
export const choiceKey = (s: string) => choiceName(s).toLowerCase();

/** browser.storage.local key. Absent while Notion is not connected. Watch it with browser.storage.onChanged. */
export const COLORS_KEY = 'notionColors';
export const getNotionColors = async (): Promise<NotionColors | null> => ((await browser.storage.local.get(COLORS_KEY))[COLORS_KEY] as NotionColors | undefined) ?? null;
export const setNotionColors = (c: NotionColors | null) => (c ? browser.storage.local.set({ [COLORS_KEY]: c }) : browser.storage.local.remove(COLORS_KEY));
