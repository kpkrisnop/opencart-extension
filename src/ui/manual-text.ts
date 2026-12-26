/** The texts of the manual. Only words here: the panel is in manual.ts. The id is the address of a topic: list.html#help/<id>.
 *  A string is a paragraph. A list of pairs is a word and what it means. **Bold** is for what stands on the screen. */
import type { Status } from '../lib/schema';

export interface Topic { id: string; title: string; body: (string | [term: string, text: string, sign?: Status][])[] }

export const TOPICS: Topic[] = [
  { id: 'start', title: 'What OpenCart does', body: [
    'OpenCart is one shopping list for all your shops. When you find something in a shop, save it here with its picture, price, choice and quantity.',
    'To go back to it in the shop, click the small arrow at the end of the line.',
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
    'Open the product or your cart in the shop, then click the OpenCart button next to Chrome\'s address bar. Check the choice and the quantity before you save.',
    [
      ['From a product page', 'Click **Save as Want** or **Save as In cart**.'],
      ['From your cart', 'OpenCart sets In cart to the number in the shop\'s cart and takes those pieces from Want. If you want 6 and put 4 in the cart, you get 4 In cart, and 2 stay in Want. It shows you this first, and one click accepts it.'],
    ],
    'If a line says **×0**, nobody has filled in the quantity yet.',
  ] },
  { id: 'to-sort', title: 'To sort', body: [
    'After you buy something at Shopee, open your orders there, click the OpenCart button and record the purchases. They wait in **To sort** until you say what they belong to.',
    'On that page, what you bought is on the left and what it does to your list is on the right. If that is right, click **Confirm**. Your list stays as it is until you do.',
    [
      ['Choose another line', 'OpenCart picked the wrong line, and you want to pick the right one.'],
      ['Separate purchase', 'It was never on your list. It gets a line of its own.'],
      ['Split', 'You bought several, and they belong on more than one line, for example 1 for this line and 1 as a separate purchase.'],
      ['Ignore', 'It has nothing to do with this list.'],
    ],
    'You can undo any of this later. Open **Sorted** or **Ignored** at the bottom of the page and click **Undo**. If you deleted the line of a purchase, open your orders again and click **Sort again** there. If its line is on another list now, move it back first.',
    'Purchases waiting here are only on the computer that recorded them, so sort them on that one.',
  ] },
  { id: 'projects', title: 'Projects and tags', body: [
    [
      ['Project', 'What you are buying it for, such as Kitchen. A line can have only one.'],
      ['Tag', 'Any word that helps you find it again, such as urgent. A line can have several.'],
    ],
    'Click the name of a line to change them. To tag several lines at once, tick them, type the tag and click **Add tag**.',
    'If you need the same product for two projects, each project gets its own line. Tags never split a line in two.',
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
    'When you delete or move lines, a message with **Undo** appears for about 10 seconds.',
    'On a shared list, **Delete** removes the line for everyone. If you bought it, set it to Bought instead.',
    'To make a backup, click **All**, clear the search and the filters, then choose **Export** and **JSON**. The file holds only the lines you can see, or only the ticked ones if you ticked any. **Import** puts them back.',
    'Back up each list separately. Purchases still waiting in To sort are not in the file.',
  ] },
];
