import { liveValue } from './engine';
import type { ExtractResult } from './extract';
import type { Extracted } from './extracted';

/** Names (JSON keys, attributes, meta tags, URL parameters) whose values identify a person or a login. "memberPrice" and the like stay. */
const PRIVATE = /^(?!.*(?:price|review|rating))(?:.*(?:e-?mail|phone|mobile|address|post-?_?code|zip-?_?code|user-?_?(?:name|info|id)|nick-?_?name|(?:first|last|full)-?_?name|passw|token|secret|session|csrf|xsrf|auth(?!or)|cookie|recipient|receiver|consignee|customer|member|account|profile|buyer|birth|havana|(?:visitor|device|client|login|guest|anonymous|terminal|click|ali)-?_?id$|clk?id$)|(?:cna|utdid)$|umid|(?:current-?_?|data-)?user$|(?:uid|sid)$)/i;
/** Elements that show such data, by class, id or test id. */
const PRIVATE_EL = /address|phone|e-?mail|user-?_?(?:name|info)|nick-?_?name|(?:account|member|customer|first|last|full)-?_?name|recipient|receiver|consignee|post-?_?code|zip-?_?code|greeting/i;
const QTY = /qty|quantity|amount|จำนวน|input-?number|stepper|spinbutton/i;
/** Number boxes that look like a stepper but hold a code. */
const CODE = /otp|\bpin\b|phone|address|cvv|cvc/i;
/** What the shopper searched for or looked at, as JSON keys, classes, ids or test ids. */
const HISTORY = /(?:search|keyword)[\w-]*(?:histor|recent|suggest|hint|listbox|trend|popular)|(?:histor|recent|suggest|trend|popular|last|hot)(?:e?d|ly)?[\w-]*(?:search|keyword|view)/i;
/** A link to a search for some words. Shops fill their header with these from the shopper's own searches. */
const SEARCH_LINK = /[?&](?:keywords?|q|query|kw|wd|search_?(?:text|terms?|key|words?|query)?)=[^&]|\/search\/[^/?#]/i;
/** The path of a product link, which can carry the search it was found with. */
const PRODUCT_LINK = /^[^?#]*\d{5}/;
/** The same words as a parameter of any address. A number (image quality) and a "{placeholder}" stay. */
const SEARCH_PARAM = /([?&;](?:keywords?|q|query|kw|wd|search_?(?:text|terms?|key|words?|query))=)(?!\{|%7B)(?=[^&"'#\s<>]*[^\d.&"'#\s<>])[^&"'#\s<>]+/gi;
/** The place chosen for delivery or pick-up. "store" and "location" alone can be the seller's, so they need a second word. */
const PLACE = /province|district|amphoe|amphur|tambon|branch|(?:current|selected|default|preferred|nearest|pick-?_?up|my)-?_?store|store-?_?(?:code|location)|(?:current|selected|user|delivery|shipping|address)-?_?location|location-?_?(?:name|text)|service-?_?area|deliver(?:y|ing)?-?_?(?:area|zone|to$)|ship(?:ping)?-?_?to$/i;
const PIN = 'img[src*="location_pin" i], img[src*="location-pin" i], img[src*="pinlocation" i], [class*="location"][class*="icon"], [class*="icon-location"]';
/** Heading of a list made for this shopper: products opened before, picked to compare, or suggestions. */
const VIEWED = /^(?:สินค้าที่(?:คุณ)?(?:เพิ่ง)?(?:เข้า)?ดูล่าสุด|สินค้าอื่นๆ ที่คุณอาจสนใจ|เลือกสินค้าที่ต้องการเปรียบเทียบ|(?:your )?(?:recently viewed|browsing history).{0,20})$/i;
/** Other people: reviewers, and the shopper's own picture. */
const PEOPLE = /avatar|(?:comment|review|rating)s?-?_?(?:list|item)$/i;

const secretKey = (k: string) => PRIVATE.test(k) || PLACE.test(k) || HISTORY.test(k);

function scrub(v: any): any {
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, secretKey(k) && x !== null && typeof x !== 'boolean' ? 'REDACTED' : scrub(x)]));
  return typeof v === 'string' && /^\s*[[{]/.test(v) ? scrubJson(v) ?? v : v;
}

function scrubJson(s: string): string | null {
  try { return JSON.stringify(scrub(JSON.parse(s))); } catch { return null; }
}

/** Names of the chosen place: the text beside a map pin, and what page JSON holds under a place key. */
function chosenPlaces(root: Element): string[] {
  const found = new Set<string>();
  // Words of the product name stay: "ตาก" is a province and part of "ราวตากผ้า", and page JSON can list the product itself per branch.
  const product = [...root.querySelectorAll('h1')].map((e) => e.textContent!.replace(/\s+/g, ' ')).join(' ');
  const add = (s: string) => { s = s.replace(/\s+/g, ' ').trim(); if (s.length >= 3 && s.length <= 40 && s !== 'REDACTED' && !/\d|^(?:true|false|null|THB|USD|EUR|CNY|JPY)$/i.test(s) && !product.includes(s)) found.add(s); };
  root.querySelectorAll(PIN).forEach((pin) => add(besidePin(pin)?.textContent ?? ''));
  const walk = (v: any, inPlace: boolean) => {
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, inPlace || (!Array.isArray(v) && PLACE.test(k)));
    else if (inPlace && typeof v === 'string') add(v);
  };
  root.querySelectorAll('script').forEach((s) => {
    // Translations ("branch": "Branch") are not a choice.
    try { walk(JSON.parse(s.textContent ?? '', (k, v) => (/i18n/i.test(k) ? undefined : v)), false); } catch { /* not JSON */ }
  });
  return [...found];
}

/** The nearest element around a map pin that has text, if it is short enough to be a place name. */
function besidePin(pin: Element): Element | null {
  let e: Element | null = pin;
  for (let i = 0; e && i < 3 && !e.textContent?.trim(); i++) e = e.parentElement;
  const t = e?.textContent?.trim() ?? '';
  return t && t.length <= 60 ? e : null;
}

/** Sanitized copy of the page for a "Report a problem" fixture: scripts (except JSON data), styles, iframes, comments
 *  and form values removed; account data, tokens, emails, phone numbers, searches, viewed products and the chosen delivery place redacted. Runs in the page.
 *  It goes by names and patterns, so a person's name in plain text can remain: check the file before sharing it. */
export function sanitizedHtml(doc: Document): string {
  const root = doc.documentElement.cloneNode(true) as HTMLElement;
  const places = chosenPlaces(root);
  // Preloads name pictures that are cleared further down, such as the shopper's own.
  root.querySelectorAll('link[rel="preload"], link[rel="prefetch"], link[rel="modulepreload"]').forEach((l) => l.remove());
  // Attributes hold only the initial value; the fixture needs the quantity the user saw.
  const live = doc.documentElement.querySelectorAll('input, select, textarea');
  root.querySelectorAll('input, select, textarea').forEach((e, i) => {
    const type = (e.getAttribute('type') || 'text').toLowerCase();
    if (type === 'password') return e.remove();
    if (type === 'checkbox' || type === 'radio' || e.tagName === 'SELECT') return;
    const near = [e, e.parentElement, e.parentElement?.parentElement].map((x) => `${x?.getAttribute('name') ?? ''} ${x?.getAttribute('class') ?? ''} ${x?.id ?? ''} ${x?.getAttribute('aria-label') ?? ''} ${x?.getAttribute('role') ?? ''}`).join(' ');
    const qty = QTY.test(near) && !CODE.test(near) && /^\d{1,4}$/.test(liveValue(live[i]!) ?? '');
    e.setAttribute('value', qty && type !== 'hidden' ? liveValue(live[i]!) ?? '' : '');
    if (e.tagName === 'TEXTAREA') e.textContent = '';
    // The search box suggests something from earlier searches.
    if (type === 'search' || /search|keyword/i.test(`${e.getAttribute('name') ?? ''} ${e.id}`)) for (const a of ['placeholder', 'aria-label', 'title']) e.removeAttribute(a);
  });
  root.querySelectorAll('script').forEach((s) => {
    const t = (s.getAttribute('type') || '').toLowerCase();
    const json = t === 'application/ld+json' || t === 'application/json' || s.id === '__NEXT_DATA__' ? scrubJson(s.textContent ?? '') : null;
    if (json === null) s.remove();
    else s.textContent = json.replace(/</g, '\\u003c');
  });
  root.querySelectorAll('style, iframe, noscript, template, link[rel="stylesheet"], object, embed').forEach((e) => e.remove());
  root.querySelectorAll('svg').forEach((e) => (e.innerHTML = ''));
  const comments = doc.createTreeWalker(root, 128 /* SHOW_COMMENT */);
  const found: Node[] = [];
  while (comments.nextNode()) found.push(comments.currentNode);
  found.forEach((c) => c.parentNode?.removeChild(c));

  root.querySelectorAll('*').forEach((e) => {
    if (e.tagName === 'META' && PRIVATE.test(e.getAttribute('name') ?? e.getAttribute('property') ?? '')) e.setAttribute('content', 'REDACTED');
    for (const { name, value } of [...e.attributes]) {
      if (/^on/i.test(name)) e.removeAttribute(name);
      else if (secretKey(name)) e.setAttribute(name, 'REDACTED');
      else if (/^\s*[[{]/.test(value)) e.setAttribute(name, scrubJson(value) ?? value);
    }
    const label = ['class', 'id', 'data-testid', ...(e.tagName === 'SELECT' ? ['name'] : [])].map((a) => e.getAttribute(a) ?? '').join(' ');
    // A page-level wrapper can carry such a class too; blanking it would empty the report.
    const names = label.split(/\s+/);
    const secret = PRIVATE_EL.test(label) || names.some((n) => HISTORY.test(n) || PEOPLE.test(n))
      // Not a group of products, such as cart rows per branch.
      || (names.some((n) => PLACE.test(n)) && !e.querySelector('a[href] img'))
      || (e.tagName === 'A' && SEARCH_LINK.test(e.getAttribute('href') ?? '') && !PRODUCT_LINK.test(e.getAttribute('href')!)) || (!e.children.length && VIEWED.test(e.textContent!.trim()) && blankViewed(e));
    if (secret && !/^(BODY|MAIN)$/.test(e.tagName) && !e.querySelector('h1, main')) blank(e);
  });
  root.querySelectorAll(PIN).forEach((pin) => { const e = besidePin(pin); if (e && !e.querySelector('h1, main')) blank(e); });
  hidePlaces(root, places);
  // Tracking pixels: the id can also be in the path, and no adapter reads them.
  root.querySelectorAll('img:is([width="0"], [width="1"]):is([height="0"], [height="1"])').forEach((e) => e.remove());
  root.querySelectorAll('img[src^="data:"]').forEach((e) => e.setAttribute('src', ''));
  return '<!doctype html>\n' + redactText(root.outerHTML);
}

/** From the heading up to the first element that holds products: that is the list. */
function blankViewed(heading: Element): boolean {
  let e: Element | null = heading;
  while (e && !e.querySelector('a[href]')) e = e.parentElement;
  if (e && !/^(HTML|BODY|MAIN)$/.test(e.tagName) && !e.querySelector('h1, main')) blank(e);
  return true;
}

/** The place is repeated in other elements and in JSON under any key ("Stock at branch X"). */
function hidePlaces(root: Element, places: string[]) {
  if (!places.length) return;
  const hide = (s: string) => places.reduce((t, p) => t.split(p).join('REDACTED').split(encodeURIComponent(p)).join('REDACTED'), s);
  for (const e of [root, ...root.querySelectorAll('*')]) {
    for (const { name, value } of [...e.attributes]) if (!/^(class|id|type)$/.test(name) && hide(value) !== value) e.setAttribute(name, hide(value));
    for (const n of e.childNodes) if (n.nodeType === 3 && hide(n.textContent!) !== n.textContent) n.textContent = hide(n.textContent!);
  }
}

/** Replace all text under an element and drop every attribute that can repeat it (title, alt, href, data-*...). */
function blank(el: Element) {
  for (const e of [el, ...el.querySelectorAll('*')]) {
    for (const { name } of [...e.attributes]) if (!/^(class|id|type|data-testid)$/.test(name) || (name === 'id' && /\d{4}/.test(e.id))) e.removeAttribute(name); // "product-image-60463149"
    for (const n of e.childNodes) if (n.nodeType === 3 && n.textContent!.trim()) n.textContent = 'REDACTED';
  }
}

// URL syntax, also percent-encoded any number of times (a link inside a link) or JSON-escaped.
const PCT = '%(?:25)*';
const PARAM = new RegExp(`([?&;#]|\\\\u0026|${PCT}(?:3F|26|23))([\\w.-]+)(=|\\\\u003d|${PCT}3D)((?:(?!${PCT}(?:3F|26|23|22))[^?&"'#\\s<>\\\\])+)`, 'gi');
const PARAM_JSON = new RegExp(`((?:=|${PCT}3D)\\s*)(${PCT}(?:7B|5B)[^&"'#\\s<>\\\\]*)`, 'gi');
const QUOTED = /("|\\+"|&quot;)([\w.-]+)\1:(?:\1((?:(?!\1)[^<>\n])+)\1|-?\d[\d.]*)/g;
/** AliExpress pdp_npi: ...!<sku id>!ct!TH!<member id>!... */
const NPI = new RegExp(`((?:!|${PCT}21)[A-Z]{2}(?:!|${PCT}21))(?!0+(?!\\d))\\d{5,}`, 'g');
/** Its trace id, one per page view: @<30 hex digits>! */
const TRACE = new RegExp(`(@|${PCT}40)[0-9a-f]{24,}(?=!|${PCT}21)`, 'gi');
/** Parameters whose long values name a product or picture. */
const PRODUCT = /product|item|sku|goods|variant|image|img|photo/i;

/** A tracker or session id by its shape. Product ids are plain digits (up to 20) and slugs are words, so both stay. */
function opaque(s: string): boolean {
  if (/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i.test(s) || /\d{21,}/.test(s) || /\d{6,}\.\d{8,}/.test(s)) return true;
  return s.split(/[^A-Za-z0-9]+/).some((w) => /\d/.test(w) && /[a-z]/i.test(w)
    && (w.length >= 20 || (w.length >= 16 && (/^[0-9a-f]+$/i.test(w) || (/[a-z]/.test(w) && /[A-Z]/.test(w))))));
}

function redactParam(all: string, sep: string, key: string, eq: string, value: string): string {
  if (PRIVATE.test(key)) return `${sep}${key}${eq}REDACTED`;
  // A nested address: its path names a page or picture, and its own parameters match separately.
  if (PRODUCT.test(key) || /^(?:https?(?::|%))?(?:\/|%(?:25)*2F){2}/i.test(value)) return all;
  if (/^[\w.~+/=*-]+$/.test(value)) return opaque(value) ? `${sep}${key}${eq}REDACTED` : all;
  // A list of values: replace only the id, because adapters read the rest (AliExpress currency).
  return sep + key + eq + value.replace(/(%(?:25)*[0-9a-f]{2})|[\w.-]+/gi, (run, escaped) => (!escaped && opaque(run) ? 'REDACTED' : run));
}

/** Percent-encoded JSON in a parameter: clean it like page JSON, then encode it as often as it was. */
function redactParamJson(all: string, eq: string, value: string): string {
  try {
    let text = value, times = 0;
    for (; /^%/.test(text); times++) text = decodeURIComponent(text);
    const before = JSON.stringify(JSON.parse(text));
    let after = redactIds(scrubJson(text)!);
    if (after === before) return all;
    while (times--) after = encodeURIComponent(after);
    return eq + after;
  } catch { return all; }
}

/** Member, tracker and session ids in any text: a page, JSON or one URL. Running it twice changes nothing, so
 *  `npm run privacy` uses it to check the fixtures.
 *  It cannot recognise a short id under an unknown name, or an id in a URL path. */
export function redactIds(text: string): string {
  return text
    .replace(NPI, (_all, before) => before + '0')
    .replace(TRACE, '$1REDACTED')
    .replace(PARAM_JSON, redactParamJson)
    .replace(PARAM, redactParam)
    .replace(QUOTED, (all, q, key) => (PRIVATE.test(key) ? `${q}${key}${q}:${q}REDACTED${q}` : all));
}

export function redactText(html: string): string {
  return redactIds(html)
    .replace(SEARCH_PARAM, '$1REDACTED')
    .replace(/[\w.+-]+(?:@|%40)[\w-]+\.[\w.-]+/gi, 'REDACTED')
    .replace(/(?<![\d.])(?:\(?\+?66\)?[\s-]?(?:\(0\))?|0)[689](?:[\s-]?\d){8}(?!\d)/g, 'REDACTED');
}

/** The files of one report: the page, a stub of expected values to correct by hand, and where it came from. On a page of orders the id and link
 *  can come from the page's memory, which is never reported: only which rows had none. The order numbers are replaced by 1, 2, 3, as long as they were. */
export function reportFiles(r: ExtractResult, html: string, at: string) {
  const orders = r.mode === 'orders', noId = r.items.flatMap((e, i) => (e.productId ? [] : [i + 1]));
  const stub = (e: Extracted) => Object.fromEntries(
    (['name', 'price', 'currency', 'originalPrice', 'image', 'variants', 'specs', 'qty', 'seller', ...(orders ? [] : ['url', 'productId'] as const)] as const)
      .map((k) => [k, { value: e[k], required: ['name', 'price', 'currency', 'qty', 'url', 'productId'].includes(k) }]),
  );
  const numbers = !orders ? [] : [...new Set([...r.items.map((e) => e.orderId ?? ''), ...[...html.matchAll(/\/(?:order|cancellation)\/([\w-]+)/gi)].map((m) => m[1]!)])].filter((id) => id.length >= 6);
  html = numbers.reduce((text, id, i) => text.replaceAll(id, String(i + 1).padStart(id.length, '0')), html);
  const json = (o: unknown) => redactText(JSON.stringify(o, null, 2));
  return [
    { name: `${r.mode}.html`, text: html, type: 'text/html' },
    { name: `${r.mode}.expected.json`, text: json(r.mode === 'item' ? stub(r.items[0]!) : r.items.map(stub)), type: 'application/json' },
    { name: `${r.mode}.meta.json`, text: json({ url: r.pageUrl, capturedAt: at, source: r.source, failed: r.failed, ...(orders && { rowsWithoutProduct: noId }), note: 'Fix the values in expected.json by hand, then move these files to fixtures/<site>/' }), type: 'application/json' },
  ];
}
