import { findJsonLd, getPath, jsonLdNodes } from './engine';
import { cleanUrl } from './extract';
import { parsePrice } from './transforms';
import type { Extracted } from './extracted';
import type { Variant } from './schema';

const str = (v: any): string | null => {
  if (v === undefined || v === null) return null;
  if (Array.isArray(v)) return str(v[0]);
  if (typeof v === 'object') return str(v.url ?? v.name ?? v['@id']);
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s || null;
};

function meta(doc: Document, ...names: string[]): string | null {
  for (const n of names) {
    const el = doc.querySelector(`meta[property="${n}"], meta[name="${n}"]`);
    const c = el?.getAttribute('content')?.trim();
    if (c) return c;
  }
  return null;
}

function absolute(u: string | null, base: string): string | null {
  if (!u) return null;
  try { return new URL(u, base).href; } catch { return null; }
}

/** The one seller all offers name. A brand is not a store, and a marketplace page with several sellers does not say which one. */
function sellerOf(p: any): string | null {
  const offers = [p.offers ?? []].flat().flatMap((o: any) => [o, ...[o?.offers ?? []].flat()]);
  const names = new Set(offers.flatMap((o: any) => [o?.seller ?? []].flat()).map((s: any) => str(typeof s === 'object' ? s?.name : s)).filter((s) => s && !/^https?:/i.test(s)));
  return names.size === 1 ? [...names][0]! : null;
}

const listed = (o: any) => parsePrice(str(getPath(o, 'price')) ?? str(getPath(o, 'lowPrice')) ?? '');
const spec = (o: any) => [o?.priceSpecification ?? []].flat().find((s: any) => !/ListPrice|Strikethrough/i.test(String(s?.priceType)));
const offerPrice = (o: any) => listed(o) ?? parsePrice(str(spec(o)?.price) ?? '');
const offerCurrency = (o: any) => str(getPath(o, 'priceCurrency')) ?? str(spec(o)?.priceCurrency);
/** The different prices of these offers. A range is two. */
const pricesOf = (offers: any[]) => new Set(offers.flatMap((o) => { const low = offerPrice(o); return low === null ? [] : [low, Math.max(low, parsePrice(str(o.highPrice) ?? '') ?? 0)]; }));

/** The product of this page (p, or another variant beside it) with its price. Shops list an offer for each variant. With different prices only the
 *  one whose address is that of the page counts. several: the prices differ, so one from elsewhere on the page can be that of another variant. */
function offerOf(doc: Document, p: any, url: string, canonical = url): { p: any; price: number | null; currency: string | null; link: string | null; several: boolean } {
  const list = (v: any): any[] => [v ?? []].flat(Infinity), nodes = jsonLdNodes(doc), id = (v: any) => v?.['@id'] ?? v?.productGroupID;
  const full = (u: string | null) => cleanUrl(absolute(u, url) ?? '').replace(/%\w\w/g, (x) => x.toUpperCase()), path = (u: string | null) => full(u).replace(/[?#].*$/s, '');
  // A group holds its variants or only names them, or they name the group.
  const groups = [...nodes.filter((n) => n.hasVariant || /ProductGroup/i.test(String(n['@type']))), ...list(p?.isVariantOf).filter(Boolean)];
  const variantsOf = (g: any) => [...list(g.hasVariant).map((v) => (v?.offers ? v : nodes.find((n) => n.offers && id(n) && id(n) === id(v)) ?? v)), ...nodes.filter((n) => id(g) && (list(n.isVariantOf).some((v) => id(v) === id(g)) || (n.inProductGroupWithID && n.inProductGroupWithID === g.productGroupID)))];
  const offersOf = (v: any) => list(v?.offers)
    .flatMap((o) => (list(o?.offers).some((x) => offerPrice(x) !== null) ? list(o.offers) : [o])) // an AggregateOffer
    .map((o) => ({ ...o, url: str(o?.url) ?? str(v.url), of: v }));
  // Other products of the shop can stand on the page too: a group is that of the page when it holds p, or has the address of the page.
  const group = groups.find((g) => {
    const held = variantsOf(g), links = [str(g.url), ...held.flatMap(offersOf).map((o) => o.url)].filter(Boolean);
    return g === p || held.some((v) => v === p || (id(v) && id(v) === id(p))) || links.some((u) => [path(url), path(canonical)].includes(path(u))) || (!p && !links.length);
  });
  const variants = group ? variantsOf(group) : [], offers = [p, ...variants].flatMap(offersOf);
  const fit = offers.filter((o) => o.url && full(o.url) === full(url)), all = pricesOf(offers).size;
  const several = all > 1 || (all === 1 && fit.length > 0 && !pricesOf(fit).size);
  const offer = !several ? [...fit, ...offers].find((o) => listed(o) !== null) ?? offers[0] : pricesOf(fit).size === 1 ? fit.find((o) => offerPrice(o) !== null) : undefined;
  const currencies = [...new Set(offers.map(offerCurrency))];
  return {
    p: fit.includes(offer) && !p?.hasVariant && (variants.includes(p) || offersOf(p).some((o) => o.url)) ? offer.of : p, // name, number and picture must not be those of another variant
    price: several ? offerPrice(offer) : listed(offer), currency: offer ? offerCurrency(offer) : currencies.length === 1 ? currencies[0]! : null, link: offer?.url ?? null, several,
  };
}

/** "productQty-input" -> "product qty input": attribute words that a \b pattern can match. */
const words = (s: string) => s.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').toLowerCase();
const attrs = (el: Element, ...names: string[]) => words(names.map((n) => el.getAttribute(n) ?? '').join(' '));
const isBefore = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & 4) && !a.contains(b);
const visible = (el: Element) => !el.closest('[hidden], [aria-hidden="true"], template, noscript') && (el.checkVisibility?.() ?? true);

/** The text a shopper reads: without screen-reader extras; a swatch without text is read by its label, title or image alt. */
function said(el: Element): string {
  const c = el.cloneNode(true) as Element;
  c.querySelectorAll('script, style, select, [hidden], del, s, .visually-hidden, .visuallyhidden, .sr-only, .screen-reader-text').forEach((x) => x.remove());
  return str(c.textContent) ?? str(el.getAttribute('aria-label')) ?? str(el.getAttribute('title')) ?? str((el.matches('img') ? el : el.querySelector('img[alt]'))?.getAttribute('alt')) ?? '';
}

const BUY = /add to (my )?(cart|bag|basket|trolley)|\bbuy( it)? now\b|^buy$|^purchase$|\border now\b|save to cart|(หยิบ|เพิ่ม|ใส่).{0,12}(ตะกร้า|รถเข็น)|^ซื้อ(เลย|ทันที|สินค้า|ตอนนี้|สินค้าเลย)?$|^สั่งซื้อ|加入购物车|加入購物車|立即购买|立即購買|カートに入れる/i;
const CURRENCY = /[฿$€£¥₩₹]|\bTHB\b|บาท/;
const CONTROLS = 'input:not([type=hidden]), select, textarea, button, [role=radio], [role=option], [role=button]';

/** Parts of a page whose boxes and options are never the product's own. */
const ELSEWHERE = /\b(reviews?|ratings?|comments?|feedback|questions?|recommend\w*|related|similar|upsells?|cross sells?|bundles?|frequently|together|also|carousel|gallery|galleries|thumb\w*|swiper|slider|sort\w*|filters?|facets?|lang|languages?|locale|currency|country|region|cookies?|newsletter|search|pagination|mini ?cart|drawer|compare|recent\w*|viewed|login|address|shipping|delivery|payment|breadcrumbs?|menu|share|wishlist|size (chart|guide))\b/;
function elsewhere(el: Element, stop: Element): boolean {
  for (let a: Element | null = el; a && a !== stop && !a.contains(stop); a = a.parentElement)
    if (/^(nav|footer|dialog)$/i.test(a.tagName) || /^(navigation|dialog|tablist|tab|menu)$/.test(a.getAttribute('role') ?? '') || ELSEWHERE.test(attrs(a, 'id', 'class', 'aria-label', 'data-testid'))) return true;
  return false;
}

/** Headings above other products than the page's own. */
const OTHERS = /\b(related|similar|recommend\w*|also|you may|bought together|recently viewed|more (from|like))\b|สินค้า\S*(แนะนำ|เกี่ยวข้อง|ใกล้เคียง|คล้าย|สนใจ|ชอบ|เคยดู|ล่าสุด)|คุณอาจ|ซื้อคู่|相关|相關|推荐|推薦|猜你喜欢|看了又看/;
const SOLD_OUT = /^(sold out|out of stock|(currently )?unavailable|notify me( when available)?|สินค้าหมด(ชั่วคราว)?|หมด|已售罄|售罄|缺货|缺貨)$/i;
const BUTTONS = 'button, a, input[type=submit], input[type=button], [role=button]';
const buttonText = (b: Element) => str(b.textContent) ?? str(b.getAttribute('value')) ?? str(b.getAttribute('aria-label')) ?? '';
const hasButton = (el: Element, text: string) => [...el.querySelectorAll(BUTTONS)].some((b) => buttonText(b) === text);
/** One of several like blocks with the same buy button: a card in a list of products. */
function inCard(buy: Element, scope: Element): boolean {
  for (let a = buy.parentElement; a && a !== scope && !a.contains(scope); a = a.parentElement)
    if ([...a.parentElement!.children].some((o) => o !== a && o.tagName === a!.tagName && o.className === a!.className && hasButton(o, buttonText(buy)))) return true;
  return false;
}

/** From the product's heading to its first buy button: where shops put the choices. No buy button, or one that belongs to another product: nothing on the page is clearly a choice.
 *  others: the heading where other products begin. */
interface Area { heading: Element | null; buy: Element; scope: Element; others: Element | undefined }
function buyArea(doc: Document): Area | null {
  const h1s = [...doc.querySelectorAll('h1')].filter((h) => visible(h) && str(h.textContent));
  const title = str(doc.title)?.toLowerCase() ?? '';
  // Some shops make their logo an h1 too.
  const heading = h1s.length > 1 ? h1s.find((h) => title.includes(str(h.textContent)!.toLowerCase())) : h1s[0];
  if (h1s.length > 1 && !heading) return null;
  const others = [...doc.querySelectorAll('h2, h3, h4, h5, h6, [role=heading]')].find((h) => (!heading || isBefore(heading, h)) && OTHERS.test(words(h.textContent ?? '')) && visible(h));
  for (const buy of doc.querySelectorAll(BUTTONS)) {
    const t = buttonText(buy);
    if (t.length > 40 || !(BUY.test(t) || SOLD_OUT.test(t)) || (heading && !isBefore(heading, buy)) || !visible(buy)) continue;
    if (SOLD_OUT.test(t) || (others && isBefore(others, buy))) return null;
    let scope: Element | null = heading ?? buy.closest('form, [itemtype*="schema.org/Product"]');
    while (scope && !scope.contains(buy)) scope = scope.parentElement;
    if (scope && !elsewhere(buy, scope) && !inCard(buy, scope)) return { heading: heading ?? null, buy, scope, others };
  }
  return null;
}

/** Thai and Chinese put what is counted in the same word: "จำนวนชั้น" (layers) and "钻孔数量" (holes) are not how many to buy. */
const QTY = /\b(qty|quantity|quantities)\b|(^|\s)(ระบุ|เลือก|ใส่)?จำนวน(สินค้า|ชิ้น|สั่งซื้อ|ซื้อ|ที่(ต้องการ|สั่ง|ซื้อ)\S*)?(?=\s|$)|(^|\s)(购买|購買|订购|訂購|采购|採購|选择|選擇)?[数數]量(?=\s|$)/;
const NOT_QTY = /\b(min|max|minimum|maximum|stock|available|total|per|price|size|pack|moq|of)\b|คงเหลือ|ขั้นต่ำ|สูงสุด|ต่อ|库存/;
const byId = (el: Element, id: string | null) => (id ?? '').split(/\s+/).map((i) => (i && el.ownerDocument.getElementById(i)?.textContent) || '').join(' ');
const labelOf = (el: Element) => str(byId(el, el.getAttribute('aria-labelledby'))) ?? str(el.getAttribute('aria-label')) ?? str([...((el as HTMLInputElement).labels ?? [])].map(said).join(' '));

function namedQty(el: Element): boolean {
  const name = attrs(el, 'id', 'name', 'title', 'placeholder', 'data-testid') + ' ' + words(labelOf(el) ?? '');
  if (NOT_QTY.test(name)) return false;
  if (QTY.test(name) || QTY.test(attrs(el, 'class')) || QTY.test(attrs(el.parentElement!, 'class'))) return true;
  // "จำนวน [- 1 +] ชิ้น": a caption around this box and no other.
  for (let a = el.parentElement, i = 0; a && i < 3 && a.querySelectorAll('input:not([type=hidden]), select, textarea').length <= 1; a = a.parentElement, i++) {
    const t = words(str(a.textContent) ?? '').trim();
    if (t.length <= 60 && t.search(QTY) === 0) return !NOT_QTY.test(t.slice(0, 20));
  }
  return false;
}

/** The number in the product's one quantity box. Two boxes, a box far from the buy button or anything but a plain number: null. */
function readQty(doc: Document, { heading, buy, scope, others }: Area): number | null {
  const all = [...doc.querySelectorAll('input:not([type]), input[type=number], input[type=text], input[type=tel], select, [role=spinbutton]')]
    .filter((el) => (!heading || isBefore(heading, el)) && !(others && isBefore(others, el)) && visible(el) && namedQty(el) && !elsewhere(el, scope));
  const boxes = all.filter((el) => !all.some((o) => o !== el && el.contains(o)));
  if (boxes.length !== 1) return null;
  const box = boxes[0]!;
  let near = box.parentElement;
  for (let i = 0; near && !near.contains(buy); near = near.parentElement) if (++i > 10 || hasButton(near, buttonText(buy))) return null; // far away, or beside the buy button of another product
  const v = box.matches('select') ? (box as HTMLSelectElement).selectedOptions[0]?.textContent : box.matches('input') ? (box as HTMLInputElement).value : box.getAttribute('aria-valuenow');
  return /^\s*\d{1,6}(\.\d+)?\s*$/.test(v ?? '') ? Number(v) || null : null;
}

/** A group with one of these names is not a choice of the product. */
const NOT_A_CHOICE = /\b(sort\w*|order by|languages?|currency|country|region|ship\w*|deliver\w*|pay\w*|reviews?|ratings?|stars?|filters?|price|quantity|qty|stores?|branch|province|address|warranty|insurance|protection|gift|subscri\w*|install\w*|trade ?in|services?|vouchers?|coupons?|stock|seller|share|menu|search|purchase options?|size system|frequency|zoom|videos?|pictures?|photos?|images?|info|information|overview|wholesale)\b|รูปภาพ|ข้อมูล|เรียง|ภาษา|สกุลเงิน|ประเทศ|จัดส่ง|ชำระ|รีวิว|คะแนน|ตัวกรอง|ราคา|จำนวน|สาขา|จังหวัด|ที่อยู่|ประกัน|บริการ|คูปอง|ผ่อน|มาแลก|เก่าแลก|排序|语言|語言|配送|数量|數量|评价|評價|支付|服务|服務|优惠|優惠|保障|地址|价格|價格/;
const CHOICE = /^(colou?rs?|size|style|model|material|length|width|height|diameter|thickness|type|flavou?r|scent|pattern|capacity|voltage|สี|ขนาด|รุ่น|แบบ|ความยาว|ยาว|ความกว้าง|ความหนา|วัสดุ|ชนิด|ประเภท|ลาย|颜色|颜色分类|顏色|尺码|尺寸|规格|型号|款式|材质|长度)$/i;

function asName(text: string | null): string | null {
  const n = text?.split(/\s*[:：]/)[0]!.replace(/\s*[*]$/, '').trim() ?? '';
  return n && n.length <= 40 && /\p{L}/u.test(n) && !CURRENCY.test(n) && !NOT_A_CHOICE.test(words(n)) ? n : null;
}

/** Text that is clearly a caption: by its tag, its class, a colon at the end or a usual word such as "Color". */
function caption(el: Element | null | undefined): string | null {
  if (!el || el.querySelector(CONTROLS + ', h1, img') || el.matches(CONTROLS + ', h1')) return null;
  const t = said(el);
  if (!t || t.length > 60) return null;
  return /^(label|legend|dt|th|h[2-6]|strong|b)$/i.test(el.tagName) || /[:：]/.test(t) || CHOICE.test(t)
    || /\b(label|title|name|legend|heading|head|prop|property|attr|attribute|key|caption)\b/.test(attrs(el, 'class', 'id')) ? t : null;
}

/** The caption of the group in box, whose chosen option is in the child unit. null when no caption is clearly its own. */
function groupName(box: Element, unit: Element | null, scope: Element): string | null {
  for (let a: Element | null = box, inner = unit, i = 0; a && (a === scope || !a.contains(scope)) && i < 4; inner = a, a = a.parentElement, i++) {
    const legend = a.matches('fieldset') ? a.querySelector('legend') : null;
    const explicit = legend ? said(legend) : a.matches('fieldset, ul, [role=radiogroup], [role=listbox], [role=group]') ? labelOf(a) : null;
    if (explicit) return explicit;
    // The caption stands before the options in the same box, or right before the box itself.
    for (let p = inner?.previousElementSibling; p; p = p.previousElementSibling) {
      const t = caption(p);
      if (t) return t;
      if (i > 0 && (str(p.textContent) || p.matches(CONTROLS) || p.querySelector(CONTROLS + ', img'))) return null;
    }
  }
  return null;
}

const PLACEHOLDER = /^(please|select|choose|pick|make a|(none|not)\b|no (selection|choice|option)|[-–—]+|เลือก|กรุณา|โปรด|ยังไม่|ไม่ได้เลือก|ไม่ระบุ|请选|請選|未选|未選)/i;
/** A switch between units, not a size. */
const UNIT = /^(cm|mm|in|inch(es)?|ft|kg|lbs?|metric|imperial|ซม\.?|มม\.?|นิ้ว)$/i;
function asValue(text: string): string | null {
  return text && text.length <= 80 && /[\p{L}\p{N}]/u.test(text) && !CURRENCY.test(text) && !PLACEHOLDER.test(text) && !UNIT.test(text) ? text : null;
}

const MARK = /\b(selected|checked|chosen)\b/, WEAK_MARK = /\b(active|current)\b/, UNMARKED = /\b(not|non|un|no) (selected|checked|active|chosen)\b/;
const ARIA = ['aria-checked', 'aria-pressed', 'aria-selected'];

/** The chosen option of every group between the heading and the buy button that has a clear name and exactly one choice. */
function readVariants({ heading, buy, scope }: Area): Variant[] {
  const inArea = (el: Element) => (!heading || isBefore(heading, el)) && isBefore(el, buy) && !elsewhere(el, scope);
  const found: { at: Element; name: string; value: string }[] = [];
  const claimed: Element[] = [];
  const add = (box: Element, at: Element, caption: string | null, value: string | null) => {
    claimed.push(box);
    const name = asName(caption), v = value?.toLowerCase() ?? '';
    // "Color: Blue" above a marked "Red", or a dropdown that still shows its own name: nothing says which is right.
    const shown = caption?.match(/[:：]\s*(.*[\p{L}\p{N}].*)$/su)?.[1]!.toLowerCase() ?? v;
    if (v === name?.toLowerCase() || !(shown.includes(v) || v.includes(shown) || PLACEHOLDER.test(shown))) return;
    if (name && value && !(QTY.test(words(name)) || (/^\d+$/.test(name)))) found.push({ at, name, value });
  };

  for (const s of scope.querySelectorAll('select')) {
    if (!inArea(s) || !visible(s) || s.multiple || namedQty(s)) continue;
    const o = s.selectedOptions[0];
    const own = labelOf(s);
    const name = own ?? groupName(s.parentElement!, s, scope) ?? (CHOICE.test(s.name) ? s.name : null);
    add(s, s, name, o && !o.disabled && o.value !== '' ? asValue(said(o)) : null);
  }

  const radios = [...scope.querySelectorAll<HTMLInputElement>('input[type=radio]')].filter(inArea);
  for (const group of new Set(radios.map((r) => r.name))) {
    const all = radios.filter((r) => r.name === group);
    const on = all.filter((r) => r.checked);
    let box: Element = all[0]!.closest('label') ?? all[0]!.parentElement!;
    while (!all.every((r) => box.contains(r))) box = box.parentElement!;
    if (all.length === 1 && box.matches('label')) box = box.parentElement!;
    if (!group || on.length !== 1 || !box.contains(on[0]!)) { claimed.push(box); continue; }
    const label = on[0]!.labels?.[0];
    if (label && !visible(label)) continue;
    let first: Element = all[0]!;
    while (first.parentElement !== box) first = first.parentElement!;
    add(box, on[0]!, groupName(box, first, scope), asValue(label ? said(label) : said(on[0]!)));
  }

  const marked = [...scope.querySelectorAll('[aria-checked="true"], [aria-pressed="true"], [aria-selected="true"], [class*="select" i], [class*="check" i], [class*="chosen" i], [class*="active" i], [class*="current" i]')].flatMap((el) => {
    const cls = attrs(el, 'class');
    const aria = ARIA.some((a) => el.getAttribute(a) === 'true');
    const strong = aria || (MARK.test(cls) && !UNMARKED.test(cls));
    if (!strong && !(WEAK_MARK.test(cls) && !UNMARKED.test(cls))) return [];
    if (!aria && ARIA.some((a) => el.getAttribute(a) === 'false')) return [];
    if (/\btabs?\b/.test(cls) || el.matches('input, select, option') || el.querySelector('select, input:not([type=hidden]), h1') || !inArea(el) || !visible(el)) return [];
    return [{ el, strong }];
  });
  // Outermost first: "li.selected > button[aria-checked=true]" is one choice.
  const options = marked.filter(({ el }) => !marked.some((o) => o.el !== el && o.el.contains(el)));
  for (const { el, strong } of options) {
    if (claimed.some((c) => c.contains(el) || el.contains(c))) continue;
    let unit = el, box = el.parentElement!, name: string | null = null;
    for (let i = 0; i < 4 && box !== scope && !box.contains(scope); i++, unit = box, box = box.parentElement!) {
      const others = [...box.children].filter((c) => c !== unit && c.tagName === unit.tagName && !caption(c));
      const single = !others.length && strong && el.matches('button, a, li, label, [role]');
      if (!others.length && !single) continue;
      if (options.some((o) => o.el !== el && box.contains(o.el))) break; // several chosen: not one group with one choice
      const kin = [unit, ...others];
      name = groupName(box, [...box.children].find((c) => kin.includes(c))!, scope);
      if (asName(name) || others.length) break;
    }
    // Claims the option only: a wide box must not hide other groups.
    add(el, el, name, asValue(said(el)));
  }

  // One name with two values: one of them is wrong, and nothing says which.
  const clear = found.filter((f) => found.every((o) => o.name.toLowerCase() !== f.name.toLowerCase() || o.value.toLowerCase() === f.value.toLowerCase()));
  return clear.filter((f, i) => clear.findIndex((o) => o.name.toLowerCase() === f.name.toLowerCase()) === i)
    .sort((a, b) => (isBefore(a.at, b.at) ? -1 : 1)).map(({ name, value }) => ({ name, value }));
}

function jsonLdSpecs(p: any): Record<string, string> {
  return Object.fromEntries([p?.additionalProperty ?? []].flat().flatMap((x: any) => {
    const name = str(x?.name), value = [x?.value ?? []].flat().map(str).filter(Boolean).join(', ');
    return name && value ? [[name, x.unitText ? `${value} ${str(x.unitText)}` : value]] : [];
  }));
}

const SPECS = /\b(specs?|specifications?|details?|attributes?|properties|technical|additional information|product information|description)\b|ข้อมูล|คุณสมบัติ|คุณลักษณะ|รายละเอียด|สเปค|参数|參數|规格|規格|详情/;
const NOT_SPECS = /\b(shipping|delivery|returns?|refunds?|store|seller|payment|contact)\b|จัดส่ง|ผู้ขาย|ร้านค้า|สาขา|คืนสินค้า|ชำระ|ติดต่อ|配送|店铺|卖家|賣家|退货|退貨/;
function aboutSpecs(el: Element): boolean {
  for (let a: Element | null = el, i = 0; a && a !== el.ownerDocument.body && i < 6; a = a.parentElement, i++) {
    const before = a.previousElementSibling;
    const title = before && (before.textContent ?? '').length < 200 ? words(str(before.textContent) ?? '') : '';
    if (NOT_SPECS.test(title)) return false;
    if (SPECS.test(attrs(a, 'id', 'class', 'aria-label')) || SPECS.test(title)) return true;
  }
  return false;
}

/** Two-column tables and dl lists in the product's details. A price ladder, size chart or table with a header row is not a list of names and values. */
function tableSpecs(doc: Document, area: Area | null): Record<string, string> {
  const out = new Map<string, string>();
  const stop = area?.heading ?? doc.querySelector('h1') ?? doc.body;
  for (const el of doc.querySelectorAll('table, dl')) {
    if (el.querySelector(CONTROLS + ', table, dl') || elsewhere(el, stop) || !aboutSpecs(el)) continue;
    let pairs: (Element | null)[][];
    if (el.matches('table')) {
      const rows = [...(el as HTMLTableElement).rows].map((r) => [...r.cells]).filter((c) => c.length !== 1);
      if (rows.some((c) => c.length !== 2) || rows[0]?.every((c) => c.tagName === 'TH')) continue;
      pairs = rows;
    } else {
      pairs = [...el.querySelectorAll('dt')].map((dt) => [dt, dt.nextElementSibling]);
      if (pairs.some(([, dd]) => dd?.tagName !== 'DD') || el.querySelectorAll('dd').length !== pairs.length) continue;
    }
    const list = pairs.map(([k, v]) => [said(k!).replace(/\s*[:：]$/, ''), said(v!)] as const);
    if (list.length < 2 || list.some(([k]) => k.length > 60 || /^[\d<>≥≤]/.test(k) || /^(\d?x{0,4}[sml]|size|ไซส์)$/i.test(k))) continue;
    for (const [k, v] of list) if (k && v && v.length <= 300 && !out.has(k)) out.set(k, v);
  }
  return Object.fromEntries(out);
}

/** Site-independent extraction: JSON-LD Product, then microdata, then Open Graph / product meta, then the document. */
export function genericExtract(doc: Document, url: string): Partial<Extracted> {
  const out: Partial<Extracted> = {};
  const set = <K extends keyof Extracted>(k: K, v: Extracted[K] | null | undefined) => {
    if (v !== null && v !== undefined && (out[k] === undefined || out[k] === null)) out[k] = v;
  };

  // Some shops put the home page in canonical/og:url on every page; using it would give all products one id.
  const isHome = (u: string) => /^https?:\/\/[^/?#]+\/?$/.test(cleanUrl(u));
  const pageLink = (u: string | null) => (u && isHome(u) && !isHome(url) ? null : u);

  // Canonical URL beats anything a JSON-LD offer says (AliExpress offers point at the th. mirror).
  set('url', pageLink(absolute(doc.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? null, url)));

  // 1. JSON-LD
  const { p, price, currency, link, several } = offerOf(doc, findJsonLd(doc, 'Product'), url, out.url ?? url);
  set('price', price); // several and none fits: stays empty, and the popup asks
  set('currency', currency);
  if (p) {
    set('name', str(p.name));
    const imgs = ([] as any[]).concat(p.image ?? []).map(str).filter((x): x is string => !!x).map((u) => absolute(u, url)!).filter(Boolean);
    if (imgs.length) { set('images', imgs); set('image', imgs[0]); }
    set('sku', str(p.sku));
    set('productId', str(p.sku) ?? str(p.productID) ?? str(p.mpn));
    set('seller', sellerOf(p));
    set('description', str(p.description));
    set('url', absolute(str(p.url) ?? link, url));
  }

  // 2. Microdata
  const md = doc.querySelector('[itemtype*="schema.org/Product"]');
  if (md) {
    const prop = (n: string) => {
      // Only the product's own properties and its offer's: a nested brand, review or related product has a "name" too.
      const el = [...md.querySelectorAll(`[itemprop="${n}"]`)].find((e) => {
        const scope = e.parentElement!.closest('[itemscope], [itemtype]');
        return scope === md || (n !== 'name' && /Offer/.test(scope?.getAttribute('itemtype') ?? ''));
      });
      const link = n === 'image' ? el?.getAttribute('src') ?? el?.getAttribute('href') : null;
      return el ? str(el.getAttribute('content') ?? link ?? el.textContent) : null;
    };
    set('name', prop('name'));
    if (!several) set('price', parsePrice(prop('price') ?? ''));
    set('currency', prop('priceCurrency'));
    const img = absolute(prop('image'), url);
    if (img) { set('image', img); set('images', [img]); }
    set('sku', prop('sku'));
    set('productId', prop('sku') ?? prop('productID'));
  }

  // 3. Open Graph / product meta
  set('name', meta(doc, 'og:title', 'twitter:title'));
  if (!several) set('price', parsePrice(meta(doc, 'product:price:amount', 'og:price:amount') ?? ''));
  set('currency', meta(doc, 'product:price:currency', 'og:price:currency'));
  const ogImg = absolute(meta(doc, 'og:image', 'twitter:image'), url);
  if (ogImg) { set('image', ogImg); set('images', [ogImg]); }
  set('description', meta(doc, 'og:description', 'description'));

  // 4. Document
  const og = pageLink(absolute(meta(doc, 'og:url'), url));
  set('url', og ? cleanUrl(og) : url);
  set('name', str(doc.querySelector('h1')?.textContent) ?? str(doc.title));

  // 5. What the shopper chose, and the specifications. All of these stay empty when there is any doubt.
  const area = buyArea(doc);
  if (area) {
    set('qty', readQty(doc, area));
    const variants = readVariants(area);
    if (variants.length) set('variants', variants);
  }
  const specs = { ...tableSpecs(doc, area), ...jsonLdSpecs(p) };
  if (Object.keys(specs).length) set('specs', specs);
  return out;
}
