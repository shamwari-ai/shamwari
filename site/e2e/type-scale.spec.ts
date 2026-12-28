import { expect, test } from '@playwright/test';
import { ask, closeChats, openAccount, openChat, openChats, openSection } from './helpers';
import { iconsOnScreen, sizesOnScreen } from './type-scale';

test('one text scale (17px, 15px for notes) and one icon scale (16, 20, 24px) on every screen of a phone', async ({ page }) => {
  const onScale = async (where: string) => {
    const { '17px': _main, '15px': _note, ...other } = await sizesOnScreen(page);
    expect(other, where).toEqual({});
    const { '16px': _small, '20px': _icon, '24px': _bar, ...odd } = await iconsOnScreen(page);
    expect(odd, `icons, ${where}`).toEqual({});
  };
  await openChat(page);
  await onScale('home');
  await ask(page, 'Show markdown please');
  await expect(page.locator('article.msg.bot .cite').first()).toBeVisible();
  await onScale('a formatted answer');
  await openChats(page);
  await onScale('the drawer');
  await openAccount(page);
  await onScale('Settings');
  await page.locator('#settings-close').click();
  await closeChats(page);
  for (const name of ['Projects', 'Artifacts', 'Plugins'] as const) {
    await openSection(page, name);
    await onScale(name);
  }
});
