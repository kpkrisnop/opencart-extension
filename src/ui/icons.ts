/** One set: a 20 px grid, lines of 1.7. Decoration only, so the control beside an icon always has a name. */
const PATHS = {
  search: '<circle cx="9" cy="9" r="5.5"/><path d="M13 13l4 4"/>',
  list: '<path d="M7 5h10M7 10h10M7 15h10M3.5 5h.01M3.5 10h.01M3.5 15h.01"/>',
  grid: '<path d="M3.5 3.5h5v5h-5zM11.5 3.5h5v5h-5zM3.5 11.5h5v5h-5zM11.5 11.5h5v5h-5z"/>',
  panel: '<path d="M2.5 4h15v12h-15zM12 4v12"/>',
  gear: '<circle cx="10" cy="10" r="2.6"/><path d="M8.6 2.5h2.8l.5 2.1 1.5.9 2.1-.7 1.4 2.5-1.6 1.5v1.8l1.6 1.5-1.4 2.5-2.1-.7-1.5.9-.5 2.1H8.6l-.5-2.1-1.5-.9-2.1.7-1.4-2.5 1.6-1.5V8.8L3.1 7.3l1.4-2.5 2.1.7 1.5-.9z"/>',
  pencil: '<path d="M4 16l.8-3.6L13.2 4 16 6.8l-8.4 8.4zM11.2 6l2.8 2.8"/>',
  open: '<path d="M11 4h5v5M16 4l-7 7M8 5H4v11h11v-4"/>',
  noimg: '<path d="M3 4.5h14v11H3zM3.5 14l4-4 3 3 2.5-2.5 3.5 3.5"/><circle cx="12.7" cy="7.8" r=".9"/>',
  minus: '<path d="M5 10h10"/>',
  plus: '<path d="M10 5v10M5 10h10"/>',
  close: '<path d="M5.5 5.5l9 9M14.5 5.5l-9 9"/>',
  help: '<circle cx="10" cy="10" r="7.5"/><path d="M7.8 8.1a2.2 2.2 0 1 1 3.3 1.9c-.8.5-1.1.9-1.1 1.8M10 14.2h.01"/>',
  chevron: '<path d="M6 8l4 4 4-4"/>',
  // One for each status.
  want: '<circle cx="10" cy="10" r="5.6"/>',
  'in-cart': '<path d="M2.5 4h2.2l1.9 8.5h8l1.9-6.2H5.3"/><circle cx="7.7" cy="15.7" r="1.1"/><circle cx="13.5" cy="15.7" r="1.1"/>',
  bought: '<path d="M4 10.5l4 4 8-9"/>',
  dropped: '<path d="M5.5 5.5l9 9M14.5 5.5l-9 9"/>',
};
export function icon(name: keyof typeof PATHS): SVGSVGElement {
  const t = document.createElement('template');
  t.innerHTML = `<svg class="ic" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="miter" stroke-linecap="square" aria-hidden="true">${PATHS[name]}</svg>`;
  return t.content.firstElementChild as SVGSVGElement;
}
