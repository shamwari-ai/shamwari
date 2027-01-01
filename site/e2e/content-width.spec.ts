import { expect, test } from '@playwright/test';
import { ask, openChat } from './helpers';

// On a phone the content gets the width (owner, 2027-01-01; the numbers are Mzizi's, mzizi-dev/mzizi-registry#973): the words in
// a row with an icon get 155px at 320 and 200px at 390, and whatever stands beside them gives way first.
for (const [width, words] of [[320, 155], [390, 200]] as const) {
  test(`at ${width}px a source's title is not squeezed by its link`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    await openChat(page);
    await ask(page, 'Is everyone equal under the law?');
    const cite = page.locator('.cite').first();
    await expect(cite).toBeVisible();
    const more = (await cite.locator('.cite-more').boundingBox())!;
    const chevron = (await cite.locator('.chev').boundingBox())!;
    expect(more.x + more.width - (chevron.x + chevron.width)).toBeGreaterThanOrEqual(words);
    const link = (await cite.locator('.cite-link').boundingBox())!;
    expect(Math.min(link.width, link.height), 'the link keeps its tap area').toBeGreaterThanOrEqual(45);
    await expect(cite.getByRole('link', { name: 'Open source' }), 'drawn as an arrow, it keeps its name').toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test('at 320px an empty question box shows its words whole, and Send is back with the first letter', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await openChat(page);
  const q = page.locator('#q');
  await expect(page.locator('#mic')).toBeVisible();
  await expect(page.locator('#send')).toBeHidden();
  const room = await q.evaluate((el: HTMLTextAreaElement) => {
    const css = getComputedStyle(el);
    const pen = document.createElement('canvas').getContext('2d')!;
    pen.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
    return el.clientWidth - parseFloat(css.paddingInlineStart) - parseFloat(css.paddingInlineEnd) - pen.measureText(el.placeholder).width;
  });
  expect(room).toBeGreaterThanOrEqual(0);
  await q.fill('M');
  await expect(page.locator('#send')).toBeEnabled();
});

test('at 320px the chat title has the menu button\'s room, and a tap on it opens the same menu', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await openChat(page);
  await ask(page, 'When should I plant maize if the rains come late?');
  await expect(page.locator('article.msg.bot:not(.pending)').first()).toBeVisible();
  await expect(page.locator('#chat-menu')).toBeHidden();
  expect((await page.locator('h1#chat-title').boundingBox())!.width).toBeGreaterThanOrEqual(155);
  await page.locator('#chat-title-hit').click();
  await expect(page.locator('#chat-tools')).toBeVisible();
});
