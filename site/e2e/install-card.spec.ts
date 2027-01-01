import { expect, test, type Page } from '@playwright/test';
import { begin, ask, openChat } from './helpers';

// "Keep Shamwari close": the card is offered once, from the second visit, and a "Later" is remembered.

/** What Chrome sends when a page can be installed. A headless browser never sends it by itself. */
const offerInstall = (page: Page) =>
  page.evaluate(() => {
    const e = new Event('beforeinstallprompt', { cancelable: true });
    Object.assign(e, { prompt: async () => void ((window as unknown as { prompted: boolean }).prompted = true) });
    dispatchEvent(e);
  });

test('the install card waits for the second visit, installs, and is not offered again', async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('first')) {
      sessionStorage.setItem('first', '1');
      localStorage.removeItem('shamwari.installCard');
    }
  });
  const card = page.locator('#install-note');
  await openChat(page);
  // A first visit counts one or more loads (the worker may replace the page), so the state is set by name.
  await page.evaluate(() => localStorage.removeItem('shamwari.installCard'));
  await page.reload();
  await page.waitForSelector('html[data-ready="true"]');
  await offerInstall(page);
  await expect(card).toBeHidden();

  await page.reload();
  await page.waitForSelector('html[data-ready="true"]');
  await offerInstall(page);
  await expect(card).toBeVisible();
  await expect(card).toContainText('Keep Shamwari close');
  await card.getByRole('button', { name: 'Install app' }).click();
  expect(await page.evaluate(() => (window as unknown as { prompted?: boolean }).prompted)).toBe(true);
  await expect(card).toBeHidden();

  await page.reload();
  await page.waitForSelector('html[data-ready="true"]');
  await offerInstall(page);
  await expect(card).toBeHidden();
});

test('an iPhone gets the taps instead of an install button, and an update takes the card\'s place', async ({ browser }) => {
  const context = await browser.newContext({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1', viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.addInitScript(() => localStorage.setItem('shamwari.installCard', 'visited'));
  await openChat(page);
  const card = page.locator('#install-note');
  await expect(card).toBeVisible();
  await expect(card).toContainText('tap Share, then Add to Home Screen, then Add');
  await expect(card.getByRole('button', { name: 'Install app' })).toBeHidden();
  expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await begin(page);
  await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new Event('controllerchange')));
  await expect(page.locator('#update-note')).toBeVisible();
  await expect(card).toBeHidden();
  await context.close();
});

test('the install card never stands beside an answer', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('shamwari.installCard', 'visited'));
  await openChat(page);
  await offerInstall(page);
  await expect(page.locator('#install-note')).toBeVisible();
  await ask(page, 'Does everyone have equal rights before the law?');
  await expect(page.locator('#install-note')).toBeHidden();
});

test('the receipt hangs off the corner of the question and adds no height to it', async ({ page }) => {
  await openChat(page);
  await ask(page, 'Does everyone have equal rights before the law?');
  const question = page.locator('.msg.user').first();
  const receipt = question.locator('[data-slot="message-receipt"][title="Answered"]');
  await expect(receipt).toBeVisible();
  await expect(receipt.locator('svg')).toBeVisible();
  const q = (await question.boundingBox())!;
  const r = (await receipt.boundingBox())!;
  expect(r.x).toBeLessThan(q.x);
  expect(r.y).toBeLessThan(q.y);
  const before = q.height;
  await receipt.evaluate((el) => el.remove());
  expect((await question.boundingBox())!.height).toBe(before);
});
