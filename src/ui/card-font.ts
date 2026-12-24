import latin from '@fontsource-variable/noto-sans-thai/files/noto-sans-thai-latin-wght-normal.woff2?inline';
import thai from '@fontsource-variable/noto-sans-thai/files/noto-sans-thai-thai-wght-normal.woff2?inline';

/** The font of base.css for the card on a shop's page, as text, because it goes there as an argument. Without the narrow width, which the card
 *  does not use. The ranges are those of base.css (tests/shop-card.test.ts compares them). */
export const CARD_FONT: CardFont = [
  { data: thai.slice(thai.indexOf(',') + 1), range: 'U+02D7, U+0303, U+0331, U+0E01-0E5B, U+200C-200D, U+25CC' },
  { data: latin.slice(latin.indexOf(',') + 1), range: 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD' },
];
/** data: a woff2 file in base64. */
export type CardFont = { data: string; range: string }[];
