import { expect, test } from '@playwright/test';
import { ask, backToChat, openAccount, openChat, openPrivacy, underTheFloor } from './helpers';

// Profile and Settings are pages of the chat (an address after the #), and each thing they list has a page of its own. Their code
// and markup load apart from the chat (src/chat/pages.ts), so a failure to load them has to be said and be recoverable.

const PAGES = [
  'profile', 'profile/apps', 'settings', 'settings/theme', 'settings/language', 'settings/offline', 'settings/install', 'settings/version',
  'settings/sign-out', 'settings/privacy', 'settings/save-chats', 'settings/delete-history', 'settings/kept',
];

test('every page opens at its own address, shows only itself, fits the screen and meets the Bundu floor', async ({ page }) => {
  await openChat(page);
  for (const at of PAGES) {
    await page.evaluate((hash) => void (location.hash = hash), at);
    const own = page.locator(`[data-page="${at}"]`);
    await expect(own).toBeVisible();
    await expect(page.locator('[data-page]:visible')).toHaveCount(1);
    await expect(own.locator('[data-slot="profile-tab"][aria-current="page"]')).toHaveCount(1);
    expect(await page.locator('main > [data-panel]:visible').evaluate((el) => el.scrollWidth - el.clientWidth), `${at} scrolls sideways`).toBeLessThanOrEqual(0);
    expect(await underTheFloor(page), at).toEqual([]);
  }
});

test('a page is a real address: a reload keeps it and Back returns to the row that opened it', async ({ page }) => {
  await openChat(page);
  await openAccount(page, 'theme');
  await expect(page).toHaveURL(/#settings\/theme$/);
  await expect(page.locator('[data-page="settings/theme"] h2').first()).toBeFocused();
  await page.goBack();
  await expect(page.locator('[data-page="settings"]')).toBeVisible();
  await expect(page.locator('[data-page="settings"] a[href="#settings/theme"]')).toBeFocused();
  await page.goForward();
  await page.reload();
  await expect(page.locator('[data-page="settings/theme"]')).toBeVisible();
  await backToChat(page);
  await expect(page.locator('#q')).toBeVisible();
});

test('the card leads from Settings to Profile and back, and the counts are the real ones', async ({ page }) => {
  await openChat(page);
  await ask(page, 'Is everyone equal under the law?');
  await expect(page.locator('article.msg.bot .cite').first()).toBeVisible();
  await openAccount(page);
  await page.locator('#settings-page').getByRole('link', { name: 'Profile' }).click();
  const chats = page.locator('[data-page="profile"] a[href="#chat"]');
  await expect(chats).toContainText('1');
  await page.locator('#profile-page').getByRole('link', { name: 'Settings' }).click();
  await expect(page.locator('[data-page="settings"]')).toBeVisible();
});

test('the theme is chosen on its page, is remembered, and Device gives the choice back', async ({ page }) => {
  await openChat(page);
  await openAccount(page, 'theme');
  const theme = page.getByRole('radiogroup', { name: 'Theme' });
  await expect(theme.getByRole('radio', { name: 'Device' })).toBeChecked();
  const paper = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const before = await paper();
  await theme.locator('label', { hasText: 'Dark' }).click();
  await expect.poll(paper).not.toBe(before);
  await page.reload();
  await expect(theme.getByRole('radio', { name: 'Dark' })).toBeChecked();
  await theme.locator('label', { hasText: 'Device' }).click();
  await expect.poll(paper).toBe(before);
});

test('language is a radio group: every language in view, one tap each, arrow keys move between them, 45px rows', async ({ page }) => {
  await openChat(page);
  await openAccount(page, 'language');
  const group = page.getByRole('radiogroup', { name: 'Language' });
  await expect(group.getByRole('radio')).toHaveCount(3);
  await expect(group.getByRole('radio', { name: 'English' })).toBeChecked();
  await expect(page.locator('#review')).toBeHidden();
  for (const r of await group.getByRole('radio').all()) {
    expect((await r.boundingBox())!.height, 'the whole row is the hit region').toBeGreaterThanOrEqual(45);
  }
  await group.getByRole('radio', { name: 'ChiShona' }).check();
  await expect(page.locator('html')).toHaveAttribute('lang', 'sn');
  await expect(page.locator('#review'), 'a draft says so').toBeVisible();
  await expect(page.locator('#settings-page h1')).toHaveText('Zvirongwa');
  // Arrow keys move the choice within the group (its name is now Shona, so find it by id).
  await page.locator('#lang').getByRole('radio', { name: 'ChiShona' }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#lang').getByRole('radio', { name: 'isiNdebele' })).toBeChecked();
  await expect(page.locator('html')).toHaveAttribute('lang', 'nd');
});

test('a copy of every chat can be saved as one text file', async ({ page }) => {
  await openChat(page);
  await openPrivacy(page, 'save-chats');
  await expect(page.locator('#save-chats'), 'nothing to save yet').toBeDisabled();
  await backToChat(page);
  await ask(page, 'Is everyone equal under the law?');
  await expect(page.locator('article.msg.bot .cite').first()).toBeVisible();
  await openPrivacy(page, 'save-chats');
  await expect(page.locator('[data-page="settings/save-chats"]')).toContainText('Chats on this device: 1');
  const saved = page.waitForEvent('download');
  await page.locator('#save-chats').click();
  const file = await saved;
  expect(file.suggestedFilename()).toMatch(/^shamwari-\d{4}-\d\d-\d\d\.txt$/);
  const chunks: Buffer[] = [];
  for await (const c of await file.createReadStream()) chunks.push(c as Buffer);
  expect(Buffer.concat(chunks).toString('utf8')).toContain('Is everyone equal under the law?');
});

test('the pages work with no network once the app is on the device', async ({ page, context }) => {
  await openChat(page);
  await context.setOffline(true);
  await openPrivacy(page, 'kept');
  await expect(page.locator('[data-page="settings/kept"]')).toContainText('saved on this device only');
});

test.describe('without a service worker', () => {
  test.use({ serviceWorkers: 'block' });
  test('when the pages cannot be loaded it says so, and Try again loads them', async ({ page }) => {
    await page.route('**/chat/pages/', (r) => r.abort());
    await openChat(page, undefined, { settle: false });
    await page.evaluate(() => void (location.hash = 'settings'));
    await expect(page.locator('#settings-page').getByRole('alert')).toContainText('could not be loaded');
    await page.unroute('**/chat/pages/');
    await page.locator('#settings-page').getByRole('button', { name: 'Try again' }).click();
    await expect(page.locator('[data-page="settings"]')).toBeVisible();
  });
});
