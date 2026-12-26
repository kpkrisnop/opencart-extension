// What each button does, for the hints (hint.ts). One or two short sentences, in the words of the manual. No DOM here, so it can be tested alone.

export const HINTS = {
  // The page To sort
  confirm: 'Change your list as shown above. You can undo this later under Sorted.',
  'choose-another': 'Pick a different line of your list for this purchase. Nothing changes before you click Confirm.',
  choose: 'Find the line of your list that this purchase belongs to. Nothing changes before you click Confirm.',
  separate: 'For something that was not on your list. When you click Confirm, it gets a line of its own, marked Bought.',
  split: 'Divide this purchase over more than one line, for example 1 for this line and 1 as a separate purchase.',
  'do-not-split': 'Put the whole purchase in the first part again. The other parts go away.',
  'add-line': 'Give a part of this purchase to one more line of your list.',
  'add-separate': 'Make a part of this purchase a line of its own, marked Bought.',
  ignore: 'For a purchase that has nothing to do with this list. It stays recorded under Ignored, where you can undo this.',
  remove: 'Forget this purchase, for example because it belongs on another list. There is no Undo, but you can record it again from the page of your orders.',
  'undo-sorted': 'Take back what this purchase did to your list. It then waits in To sort again.',
  'undo-ignored': 'Put this purchase back in To sort. Your list does not change.',
  // Saving in the popup
  'save-want': 'Put it on your list as something you still have to buy.',
  'save-in-cart': 'Put it on your list as something you have put in the shop\'s cart already. OpenCart does not put it in the cart.',
  // The page of orders in the popup
  record: 'Keep what is ticked in To sort. Your list stays as it is until you sort it there.',
  'sort-again': 'Put this purchase back in To sort, so that you can decide again. It is not recorded twice.',
  show: 'Open this purchase under Sorted, to see what it did to your list. Undo is there too.',
} as const;
export type Hint = keyof typeof HINTS;
