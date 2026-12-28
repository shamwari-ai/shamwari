import { expect, test } from '@playwright/test';
import { ask, openAccount, openChat } from '../e2e/helpers';
import { iconsOnScreen, sizesOnScreen } from '../e2e/type-scale';

test('one text scale (16px, 15px for notes) and one icon scale (16, 20, 24px) with a mouse, in the chat and in Settings', async ({ page }) => {
  await openChat(page);
  await ask(page, 'Show markdown please');
  await expect(page.locator('article.msg.bot .cite').first()).toBeVisible();
  for (const where of ['the chat', 'Settings']) {
    if (where === 'Settings') await openAccount(page);
    const { '16px': _main, '15px': _note, ...other } = await sizesOnScreen(page);
    expect(other, where).toEqual({});
    const { '16px': _small, '20px': _icon, '24px': _bar, ...odd } = await iconsOnScreen(page);
    expect(odd, `icons, ${where}`).toEqual({});
  }
});
