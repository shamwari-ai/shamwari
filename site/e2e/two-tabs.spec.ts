import { expect, test, type Page } from '@playwright/test';
import { ask, openChat } from './helpers';

// Chats live on the device only, so what one tab writes must never be overwritten by another tab's older copy of the same chat.
const said = (page: Page) => page.locator('article.msg.user [data-slot="message-text"]').allInnerTexts();

test('the same chat open in two tabs keeps the questions and answers of both', async ({ page, context }) => {
  await openChat(page);
  await ask(page, 'First question');
  // Its answer is on screen, so the question is stored: a second tab opened before that has nothing to read.
  await expect(page.locator('article.msg.bot:not(.pending)')).toHaveCount(1);
  const other = await context.newPage();
  await openChat(other);
  await expect(other.locator('article.msg.user')).toHaveCount(1);
  await ask(page, 'Asked in tab A');
  await ask(other, 'Asked in tab B');
  // The tab that wrote last shows both at once, in the order they were asked.
  await expect.poll(() => said(other)).toEqual(['First question', 'Asked in tab A', 'Asked in tab B']);
  await page.reload();
  await expect.poll(() => said(page)).toEqual(['First question', 'Asked in tab A', 'Asked in tab B']);
  await expect(page.locator('article.msg.bot:not(.pending)')).toHaveCount(3);
});

test('both tabs asking at the same moment lose nothing, and a tab catches up when it is shown again', async ({ page, context }) => {
  await openChat(page);
  await ask(page, 'First question');
  await expect(page.locator('article.msg.bot:not(.pending)')).toHaveCount(1);
  const other = await context.newPage();
  await openChat(other);
  await Promise.all([ask(page, 'Asked in tab A'), ask(other, 'Asked in tab B')]);
  for (const tab of [page, other]) await expect(tab.locator('article.msg.bot.pending')).toHaveCount(0);
  await expect.poll(async () => (await said(other)).length + (await said(page)).length).toBeGreaterThanOrEqual(5);
  for (const tab of [page, other]) {
    // Shown again until the other tab has stored its answer too: one shown before that is right to have only what was stored.
    // A question or an answer that was lost never comes back, however often the tab is shown.
    await expect(async () => {
      await tab.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect.poll(async () => (await said(tab)).sort(), { timeout: 1000 }).toEqual(['Asked in tab A', 'Asked in tab B', 'First question']);
      await expect(tab.locator('article.msg.bot:not(.pending)')).toHaveCount(3, { timeout: 1000 });
    }).toPass({ timeout: 10_000 });
  }
});
