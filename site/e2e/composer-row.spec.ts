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
      // The label clips what is outside its box, so the letters' own ink has to end above the bottom of it.
      const room = await label.evaluate((el) => {
        const css = getComputedStyle(el);
        const pen = document.createElement('canvas').getContext('2d')!;
        pen.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
        const m = pen.measureText(el.textContent!.trim());
        const baseline = (el.clientHeight - m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2 + m.fontBoundingBoxAscent;
        return { below: el.clientHeight - baseline - m.actualBoundingBoxDescent, across: el.clientWidth - el.scrollWidth };
      });
      expect(room.below).toBeGreaterThanOrEqual(0);
      expect(room.across).toBe(0);
    }
  });
}
