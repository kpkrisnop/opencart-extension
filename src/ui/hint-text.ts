// What each of these buttons does, for the hints (hint.ts). One or two short sentences, in the words of the manual. No DOM here, so it can be tested alone.

export const HINTS = {
  'save-want': 'Put it on your list as something you still have to buy.',
  'save-in-cart': 'Put it on your list as something you have put in the shop\'s cart already. OpenCart does not put it in the cart.',
} as const;
export type Hint = keyof typeof HINTS;
