import { expect, test } from '@playwright/test';
import { openChat, closeChats } from './helpers';

test('mobile dock opens real sections, compacts at rest and expands for a draft', async ({ page }) => {
  await openChat(page);
  const nav = page.locator('[data-slot="mzizi-bottom-nav"]');
  const q = page.locator('#q');
  await expect(nav).toBeVisible();
  await expect(page.locator('#mode-chip')).toBeHidden();
  const compact = await page.locator('#composer').boundingBox();
  await nav.getByRole('link', { name: 'Projects' }).click();
  await expect(page.locator('[data-panel="projects"]')).toBeVisible();
  await closeChats(page);
  await nav.getByRole('link', { name: 'Artifacts' }).click();
  await expect(page.locator('[data-panel="artifacts"]')).toBeVisible();
  await closeChats(page);
  await q.fill('A draft message');
  await expect(nav).toBeHidden();
  await expect(page.locator('#mode-chip')).toBeVisible();
  expect((await page.locator('#composer').boundingBox())!.height).toBeGreaterThan(compact!.height);
  await q.blur();
  await expect(nav).toBeVisible();
  await expect(q).toHaveValue('A draft message');
});

test('attachment menu is above the composer, not on top of the input', async ({ page }) => {
  await openChat(page);
  await page.locator('#plus').click();
  await expect(page.locator('#plus-menu')).toBeVisible();
  const menu = (await page.locator('#plus-menu').boundingBox())!;
  const composer = (await page.locator('#composer').boundingBox())!;
  expect(menu.y + menu.height).toBeLessThanOrEqual(composer.y + 1);
});
