import './manual.css';
import { h } from './h';
import { icon } from './icons';
import { TOPICS, type Topic } from './manual-text';

/** Behind the address of a list: the manual. With "/" and an id: one topic of it. */
export const HELP = '#help';

const words = (text: string) => text.split('**').map((s, i) => (i % 2 ? h('b', {}, s) : s));
const block = (b: Topic['body'][number]) => typeof b === 'string' ? h('p', {}, ...words(b))
  : h('dl', {}, ...b.map(([term, text, sign]) => h('div', {}, h('dt', {}, sign && icon(sign), term), h('dd', {}, ...words(text)))));

/** The manual beside the list. tab: the page is too narrow for it, so the button opens it in a tab. */
export function mountManual({ tab, first }: { tab: boolean; /** The topic to begin with. */ first: () => string }) {
  // One name: opening a topic closes the one before. Closed ones are still found by Chrome's own search in the page.
  const topics = new Map(TOPICS.map((t) => [t.id, h('details', { name: 'manual', 'data-testid': 'topic-' + t.id }, h('summary', {}, icon('chevron'), t.title), h('div', { class: 'text' }, ...t.body.map(block)))]));
  const close = h('button', { type: 'button', class: 'btn icon', 'aria-label': 'Close the manual', title: 'Close', 'data-testid': 'manual-close', onclick: () => show(false) }, icon('close'));
  const title = h('h2', { tabindex: -1 }, 'Manual');
  const el = h('aside', { class: 'manual', 'aria-label': 'Manual', hidden: true, 'data-testid': 'manual' }, h('div', { class: 'manual-top' }, title, close));
  const label = { class: 'btn icon', 'aria-label': 'Manual', title: 'Manual', 'data-testid': 'manual-open' };
  const button = tab ? h('a', { ...label, target: '_blank' }, icon('help')) : h('button', { ...label, type: 'button', 'aria-expanded': 'false', onclick: () => show(!!el.hidden) }, icon('help'));

  function show(on: boolean, id?: string) {
    const inside = el.contains(document.activeElement);
    el.hidden = !on;
    el.parentElement?.classList.toggle('helping', on);
    button.setAttribute('aria-expanded', String(on));
    if (!on) { if (inside) button.focus(); return; }
    if (!topics.get('start')!.parentElement) el.append(...topics.values()); // from the first time on
    const topic = topics.get(id ?? '') ?? ([...topics.values()].some((t) => t.open) ? undefined : topics.get(first()));
    if (topic) topic.open = true;
    title.focus({ preventScroll: true });
    topic?.scrollIntoView({ block: 'nearest' });
  }
  // Not when Esc was for something else: a menu, a question, a field.
  if (!tab) document.addEventListener('keydown', (e) => {
    const at = e.target as HTMLElement;
    if (e.key !== 'Escape' || e.defaultPrevented || el.hidden || at.closest('input, select, textarea, dialog')) return;
    show(false);
  });
  return {
    el, button,
    /** The address of a topic opens it. Then the address is again the one of the page beside it, given here. */
    route(under: string) {
      const m = /^#help(?:\/(.+))?$/.exec(location.hash);
      if (tab || !m) return;
      history.replaceState(history.state, '', location.pathname + location.search + under);
      show(true, m[1]);
    },
  };
}
