import { expect, test } from '@playwright/test';
import { openChat, openChats } from './helpers';

test('an unavailable history store is not presented as an empty account', async ({ page }) => {
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => { throw new Error('Synthetic storage failure'); };
  });
  await openChat(page);
  await openChats(page);
  await expect(page.locator('#history-unavailable')).toBeVisible();
  await expect(page.locator('#history-unavailable')).toContainText('Do not clear site data');
  await expect(page.locator('#chats-empty')).toBeHidden();
});
