/** The texts of the manual. Only words here: the panel is in manual.ts. The id is the address of a topic: list.html#help/<id>.
 *  A string is a paragraph. A list of pairs is a word and what it means. **Bold** is for what stands on the screen. */
import type { Status } from '../lib/schema';

export interface Topic { id: string; title: string; body: (string | [term: string, text: string, sign?: Status][])[] }

export const TOPICS: Topic[] = [
  { id: 'start', title: 'What OpenCart does', body: [
    'OpenCart is one shopping list for all your shops. When you find something in a shop, save it here with its picture, price, choice and quantity.',
    'It works like a logbook. Every save adds new lines with the date and time, and never changes a line that is already there.',
    'To go back to a product in the shop, click the small arrow at the end of its line.',
    'OpenCart never buys or pays for anything. You do that yourself in the shop.',
  ] },
  { id: 'status', title: 'Want, In cart, Bought, Dropped', body: [
    [
      ['Want', 'You still have to buy it.', 'want'],
      ['In cart', 'It is in the shop\'s cart, but not paid for yet.', 'in-cart'],
      ['Bought', 'You have ordered and paid for it.', 'bought'],
      ['Dropped', 'You decided not to buy it. The line stays in case you change your mind.', 'dropped'],
    ],
    'Change the status with the menu at the end of the line. To see only the lines with one status, click its name at the top of the page.',
  ] },
  { id: 'save', title: 'Save from a shop', body: [
    'Open the page in the shop, then click the OpenCart button next to Chrome\'s address bar. Check the choice and the quantity before you save.',
    [
      ['From a product page', 'Click **Save as Want** or **Save as In cart**.'],
      ['From your cart', 'Tick what you want to keep and save. The lines are In cart.'],
      ['From your orders', 'Tick what you bought and save. The lines are Bought. This works for Shopee.'],
    ],
    'If you save the same product again, you get one more line. The time on each line shows which one is newer. Delete the older line if you do not need it, change its status, or combine the two.',
    'If a line says **×0**, nobody has filled in the quantity yet.',
  ] },
  { id: 'orders', title: 'Save your Shopee orders', body: [
    'Open your orders at Shopee and scroll down until you see the ones you want. Then click the OpenCart button, correct the quantities if you need to, and save.',
    'An order you saved before says **Already saved** and is not ticked. If you tick it anyway, you get a second line.',
    'Cancelled, refunded and unpaid orders are left out.',
    'OpenCart knows which orders were saved from this computer only. If someone else saved an order from theirs, it does not say so here.',
  ] },
  { id: 'projects', title: 'Projects and tags', body: [
    [
      ['Project', 'What you are buying it for, such as Kitchen. A line can have only one.'],
      ['Tag', 'Any word that helps you find it again, such as urgent. A line can have several.'],
    ],
    'Click the name of a line to change them. To tag several lines at once, tick them, type the tag and click **Add tag**. **Remove** takes it off again.',
  ] },
  { id: 'combine', title: 'Combine equal lines', body: [
    'If you have several lines of the same product and choice and want only one, tick them and click **Combine**.',
    'The oldest line stays. It gets the sum of the quantities, the newest price, and all the prices, notes, tags and orders of the others.',
    'Status, project and currency must be the same. If they are not, OpenCart says what to change first.',
    'On a shared list, the lines become one for everyone. If someone changes the status of that line before you click **Undo**, all the lines come back with the new status.',
  ] },
  { id: 'prices', title: 'Prices, totals and shops', body: [
    [
      ['Cheaper', 'Click **cheaper than when you saved** at the top to see only those lines. Click it again to see all.'],
      ['Total', 'Tick lines to see what they cost together. Each currency has its own total.'],
      ['Shops', 'Click **Group by shop** to see the lines of each shop together, with what is still to buy there.'],
    ],
  ] },
  { id: 'lists', title: 'Several lists', body: [
    'You can have more than one list, for example one for the family and one for work. Click the gear to open **Settings**, then **Add a list**.',
    'Once you have two, a coloured button at the top shows which list you are looking at. Click it to switch.',
    'To move lines to another list, tick them and click **Move to…**. The same menu can keep a copy here.',
  ] },
  { id: 'sharing', title: 'Share a list', body: [
    'Several people can use the same list. It is shared through Notion, an online notebook, and changes reach the others in a minute or two. Click **Refresh** if you do not want to wait.',
    'To share a list or join one, you need a Notion key. Click the gear to open **Settings**, click the pencil of the list, then **Add a key**.',
    'Treat the key like a password and keep it out of group chats. Anyone who has it can read, change and delete the whole list.',
    'A list that is not connected to Notion is only on this computer.',
  ] },
  { id: 'undo', title: 'Undo and backup', body: [
    'When you delete, move or combine lines or remove a tag, a message with **Undo** appears for about 10 seconds.',
    'On a shared list, **Delete** removes the line for everyone. If you bought it, set it to Bought instead.',
    'To make a backup, click **All**, clear the search and the filters, then choose **Export** and **JSON**. The file holds only the lines you can see, or only the ticked ones if you ticked any. **Import** puts them back.',
    'Back up each list separately.',
  ] },
];
