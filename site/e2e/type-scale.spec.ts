import { expect, test } from '@playwright/test';
import { ask, backToChat, closeChats, openAccount, openPrivacy, openChat, openChats, openSection } from './helpers';
import { iconsOnScreen, monospaceOnScreen, sizesOnScreen } from './type-scale';

test('one text scale (17px, 15px for notes) and one icon scale (16, 20, 24px) on every screen of a phone', async ({ page }) => {
  const onScale = async (where: string) => {
    const { '17px': _main, '15px': _note, ...other } = await sizesOnScreen(page);
    expect(other, where).toEqual({});
    const { '16px': _small, '20px': _icon, '24px': _bar, ...odd } = await iconsOnScreen(page);
    expect(odd, `icons, ${where}`).toEqual({});
    expect(await monospaceOnScreen(page), `monospace is for code, ${where}`).toEqual([]);
  };
  await openChat(page);
  await onScale('home');
  await ask(page, 'Show markdown please');
  await expect(page.locator('article.msg.bot .cite').first()).toBeVisible();
  await onScale('a formatted answer');
  await page.locator('#panel-open').click();
  await expect(page.locator('#chat-sources a').first()).toBeVisible();
  await onScale('the panel');
  await page.locator('#panel-close').click();
  await openChats(page);
  await onScale('the drawer');
  await closeChats(page);
  await openAccount(page);
  await onScale('Settings');
  for (const item of ['theme', 'language', 'version'] as const) {
    await openAccount(page, item);
    await onScale(`Settings, ${item}`);
  }
  await openPrivacy(page);
  await onScale('Settings, privacy');
  await page.evaluate(() => void (location.hash = '#profile'));
  await expect(page.locator('#profile-page [data-page="profile"]')).toBeVisible();
  await onScale('Profile');
  await page.evaluate(() => void (location.hash = '#profile/apps'));
  await expect(page.locator('#profile-page [data-page="profile/apps"]')).toBeVisible();
  await onScale('Profile, apps');
  await backToChat(page);
  for (const at of ['search', 'projects', 'projects/edit/new', 'tasks', 'artifacts', 'plugins', 'plugins/edit/new', 'plugins/plugins', 'plugins/mcp']) {
    await page.evaluate((h) => void (location.hash = h), at);
    await expect(page.locator(`[data-panel="${at.split('/')[0]}"] [data-page]:not([hidden])`)).toHaveAttribute('data-page', at.replace('edit/new', 'edit/*'));
    await onScale(at);
  }
  await openSection(page, 'Plugins');
  await page.locator('#skill-list a').first().click();
  await onScale('one skill');
});
