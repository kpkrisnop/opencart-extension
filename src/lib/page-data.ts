import type { PageData } from './adapter-schema';

// Some shops name the product of a row only in the memory of the page (React fibers), not in the page itself.

/** What the reader needs: the adapter's "row" and "data". */
export interface PageDataAsk extends PageData { row: string }
/** One for each row, in the order of the page. Untrusted, like everything a page says. */
export interface PageDataRow {
  /** The address the row links to. With the name it shows later that this is still the same row. */
  link: string;
  values: Record<string, string | number>;
}

/** Runs in the page's own world, so it must not use anything outside itself. It reads the named values, never a whole object: the same
 *  objects hold the driver's name and phone. No path goes through an element or the window: from there it is not far to cookies and storage.
 *  It changes nothing, and gives less instead of an error. */
export function readPageData(ask: PageDataAsk): PageDataRow[] {
  const MAX_ROWS = 500, MAX_UP = 100, MAX_TEXT = 500;
  const isObject = (v: any) => v !== null && typeof v === 'object';
  const get = (from: any, path: string): string | number | undefined => {
    let v = from;
    for (const k of path.split('.')) {
      if (!isObject(v) || typeof v.nodeType === 'number' || v.window === v) return undefined;
      v = v[k];
    }
    return typeof v === 'string' ? v.slice(0, MAX_TEXT) : typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  };
  const linkOf = (row: Element) => ((row.closest('a[href]') ?? row.querySelector('a[href]'))?.getAttribute('href') ?? '').slice(0, MAX_TEXT);
  try {
    const rows = [...document.querySelectorAll(ask.row)].slice(0, MAX_ROWS), links = rows.map(linkOf);
    return rows.map((row, i) => {
      const values: PageDataRow['values'] = {};
      try {
        const start: any = row.querySelector(ask.start), key = start && Object.keys(start).find((k) => k.startsWith('__reactFiber$'));
        const others = rows.filter((_, j) => links[j] !== links[i]);
        let left = ask.take, fiber = key && start[key];
        for (let up = 0; isObject(fiber) && left.length && up < MAX_UP; up++, fiber = fiber.return) {
          // From here on it can be the data of another order.
          if (fiber.stateNode?.nodeType === 1 && others.some((o) => fiber.stateNode.contains(o))) break;
          const props = fiber.memoizedProps;
          if (!isObject(props)) continue;
          left = left.filter(({ prop, read }) => {
            for (const name of prop === undefined ? [undefined, ...Object.keys(props).slice(0, MAX_UP)] : [prop]) {
              try {
                const from = name === undefined ? props : props[name], found = Object.entries(read).map(([k, path]) => [k, get(from, path)] as const);
                if (found.some(([, v]) => v === undefined)) continue;
                for (const [k, v] of found) values[k] = v!;
                return false;
              } catch { /* a getter of the page failed: look further */ }
            }
            return true;
          });
        }
      } catch { /* not the shape we know: this row has less */ }
      return { link: links[i]!, values };
    });
  } catch { return []; }
}

/** The same address as in PageDataRow. */
export const rowLink = (row: Element) => ((row.closest('a[href]') ?? row.querySelector('a[href]'))?.getAttribute('href') ?? '').slice(0, 500);

const CUT = /\s*(?:\.{3}|…)$/;
/** The same name, also when a shop has cut the end of a long one ("Stainless pipe 304 seaml..."). */
export function nameFits(a: string, b: string): boolean {
  const [x, y] = [a, b].map((s) => s.replace(/\s+/g, ' ').trim()) as [string, string];
  if (x === y) return true;
  const starts = (cut: string, whole: string) => { const stem = cut.replace(CUT, ''); return stem !== cut && stem.length >= 10 && whole.startsWith(stem); };
  return starts(x, y) || starts(y, x);
}
