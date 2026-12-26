type Kids = (Node | string | null | undefined | false)[];
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, any> = {}, ...kids: Kids): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) (el as any)[k.toLowerCase()] = v;
    else if (k === 'value' || k === 'checked' || k === 'indeterminate') (el as any)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...(kids.filter((x) => x !== null && x !== undefined && x !== false) as (Node | string)[]));
  return el;
}

/** Make the children these, without moving a node that is already in place: a field with focus, an open menu and typed text stay as they are. */
export function swap(box: HTMLElement, ...kids: Node[]) {
  const active = document.activeElement as HTMLElement | null;
  const keep = new Set<Node>(kids);
  for (const c of [...box.childNodes]) if (!keep.has(c)) c.remove();
  kids.forEach((k, i) => { if (box.childNodes[i] !== k) box.insertBefore(k, box.childNodes[i] ?? null); });
  if (active && active !== document.activeElement && box.contains(active)) active.focus({ preventScroll: true });
}
