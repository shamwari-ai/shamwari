import { expect, test } from '@playwright/test';
import { openChat } from './helpers';

test('mobile dock opens real sections, compacts at rest and expands for a draft', async ({ page }) => {
  await openChat(page);
  const nav = page.locator('[data-slot="mzizi-bottom-nav"]');
  const q = page.locator('#q');
  await expect(nav).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Artifacts' }).locator('[data-icon]')).toHaveAttribute('data-icon', 'package');
  await expect(page.locator('.side-primary [data-section="artifacts"] [data-icon]')).toHaveAttribute('data-icon', 'package');
  await expect(page.locator('#mode-chip')).toBeHidden();
  const compact = await page.locator('#composer').boundingBox();
  await nav.getByRole('link', { name: 'Projects' }).click();
  await expect(page.locator('[data-panel="projects"]')).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Projects' })).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#chat-sidebar')).toBeHidden();
  await nav.getByRole('link', { name: 'Artifacts' }).click();
  await expect(page.locator('[data-panel="artifacts"]')).toBeVisible();
  await expect(nav.locator('[aria-current="page"]')).toHaveText('Artifacts');
  await expect(page.locator('#chat-sidebar')).toBeHidden();
  await nav.getByRole('link', { name: 'Chat' }).click();
  await expect(nav.locator('[aria-current="page"]')).toHaveText('Chat');
  await q.fill('A draft message');
  await expect(nav).toBeVisible(); // focus alone must not make a send tap miss
  await page.evaluate(() => document.documentElement.setAttribute('data-keyboard', ''));
  await expect(nav).toBeHidden();
  await expect(page.locator('#mode-chip')).toBeVisible();
  expect((await page.locator('#composer').boundingBox())!.height).toBeGreaterThan(compact!.height);
  await q.blur();
  await page.evaluate(() => document.documentElement.removeAttribute('data-keyboard'));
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

test('tap Send after typing without a keyboard does not miss the button', async ({ page }) => {
  await openChat(page);
  await page.locator('#q').fill('Is everyone equal under the law?');
  await page.locator('#send').tap();
  await expect(page.locator('article.msg.user')).toHaveCount(1);
  await expect(page.locator('article.msg.bot:not(.pending)')).toBeVisible();
});

// Keep navigation glyphs and colour controlled by the shared Mzizi shell, not the chat's inline icon defaults.
for (const theme of ['light', 'dark'] as const) {
  test(`shared Mzizi dock and mineral strip in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await openChat(page);
    await page.evaluate((theme) => document.documentElement.setAttribute('data-theme', theme), theme);
    const nav = page.locator('[data-slot="mzizi-bottom-nav"]');
    await expect(nav).toBeVisible();
    for (const icon of await nav.locator('[data-slot="icon"]').all()) {
      const box = await icon.boundingBox();
      expect(box!.width).toBeGreaterThanOrEqual(24);
      expect(box!.height).toBeGreaterThanOrEqual(24);
    }
    const active = nav.locator('[aria-current="page"]');
    const inactive = nav.locator('[data-slot="bottom-nav-item"]:not([aria-current="page"])').first();
    expect(await active.evaluate((el) => getComputedStyle(el).color)).not.toBe(await inactive.evaluate((el) => getComputedStyle(el).color));
    const strip = page.locator('[data-slot="mineral-strip"]');
    await expect(strip).toBeVisible();
    await expect(strip.locator('[data-mineral]')).toHaveCount(7);
    for (const mineral of await strip.locator('[data-mineral]').all()) {
      expect(await mineral.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
    }
  });
}

test('icon-only chat controls match the 24px mobile nav; sidebar glyphs match their row text', async ({ page }) => {
  await openChat(page);
  const size = async (selector: string) => page.locator(selector).first().evaluate((el) => {
    const style = getComputedStyle(el);
    return [style.width, style.height];
  });
  const navGlyph = await size('[data-slot="bottom-nav-item"] [data-slot="icon"]');
  expect(navGlyph).toEqual(['24px', '24px']);
  expect(await size('#plus .i')).toEqual(navGlyph);
  const sidebarFont = await page.locator('.side-primary .side-row').first().evaluate((el) => getComputedStyle(el).fontSize);
  expect(await size('.side-primary .side-icon')).toEqual([sidebarFont, sidebarFont]);
});
