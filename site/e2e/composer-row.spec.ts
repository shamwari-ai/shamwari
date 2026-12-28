import { expect, test } from '@playwright/test';
import { openChat } from './helpers';

// While a question is being written on a phone, the plus, the microphone and Send share one row; and a name under a phone tab
// is drawn whole, down to the tail of its j or g.
for (const width of [320, 360, 390]) {
  test(`at ${width}px Send stays on the row of the other buttons`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    await openChat(page);
    await page.locator('#q').fill('When should I plant maize?');
    const box = async (id: string) => (await page.locator(id).boundingBox())!;
    const [plus, mic, send, form] = [await box('#plus'), await box('#mic'), await box('#send'), await box('#composer')];
    expect(Math.abs(send.y - plus.y)).toBeLessThan(4);
    expect(Math.abs(mic.y - plus.y)).toBeLessThan(4);
    expect(send.x + send.width).toBeLessThanOrEqual(form.x + form.width);
    expect(await page.locator('#composer').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    for (const label of await page.locator('[data-slot="bottom-nav-label"]').all()) {
      // Noto's descenders need about 1.36 of the size; a shorter line clips them.
      expect(await label.evaluate((el) => el.clientHeight / parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(1.36);
    }
  });
}
