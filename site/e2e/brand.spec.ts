import { expect, test, type Page } from '@playwright/test';
import { begin, openChat } from './helpers';

// The brand colour has to look like the brand colour, and be readable, in both themes (owner, 2026-12-28: "the brand mark and
// primary colors are not working" in dark). Measured as drawn, not as written.

/** Contrast of what is painted, and how strongly coloured it is (0 is grey). The canvas turns any CSS colour into plain numbers. */
const measure = (page: Page, selector: string, property: 'color' | 'backgroundColor') =>
  page.locator(selector).first().evaluate((el, prop) => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const rgba = (css: string) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    };
    const light = (c: number[]) => {
      const [r, g, b] = c.slice(0, 3).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const own = rgba(getComputedStyle(el)[prop as 'color']);
    let behind = prop === 'color' ? el : el.parentElement;
    while (behind && rgba(getComputedStyle(behind).backgroundColor)[3] !== 255) behind = behind.parentElement;
    const ground = rgba(getComputedStyle(behind ?? document.documentElement).backgroundColor);
    const [hi, lo] = [light(own), light(ground)].sort((a, b) => b - a) as [number, number];
    return { contrast: (hi + 0.05) / (lo + 0.05), colour: Math.max(...own.slice(0, 3)) - Math.min(...own.slice(0, 3)), blue: own[2]! >= Math.max(own[0]!, own[1]!) };
  }, property);

for (const theme of ['light', 'dark'] as const) {
  // Both ways a theme arrives: from the phone, and chosen in Settings against what the phone says.
  for (const by of ['device', 'settings'] as const) {
    test(`the mark and the brand words are sodalite and readable in ${theme}, set by the ${by}`, async ({ page }) => {
      const other = theme === 'dark' ? 'light' : 'dark';
      await page.emulateMedia({ colorScheme: by === 'device' ? theme : other });
      await openChat(page);
      await begin(page);
      if (by === 'settings') await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
      const look = async (selector: string, property: 'color' | 'backgroundColor') => {
        const seen = await measure(page, selector, property);
        expect(seen.contrast, `${selector} reads on what is behind it`).toBeGreaterThanOrEqual(4.5);
        expect(seen.colour, `${selector} is a colour, not white or grey`).toBeGreaterThan(60);
        expect(seen.blue, `${selector} is blue`).toBe(true);
      };
      await look('[data-slot="app-topbar"] .brand-mark', 'backgroundColor');
      await look('[data-slot="bottom-nav-item"][aria-current="page"]', 'color');
      await page.evaluate(() => (location.hash = 'settings/version'));
      await expect(page.locator('#settings-page [data-slot="profile-section-back"]:visible').first()).toBeVisible();
      await look('#settings-page [data-slot="profile-tab"][data-state="active"]', 'color');
      await look('#settings-page [data-slot="profile-section-back"]:visible', 'color');
    });
  }
}

for (const width of [360, 1280]) {
  test(`research preview accompanies the app brand at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await openChat(page);
    await begin(page);
    const brand = page.locator('.brand:visible').first();
    const preview = brand.locator('.wordmark .note');
    await expect(brand).toHaveAccessibleName('Shamwari Research Preview');
    await expect(preview).toHaveText('Research Preview');
    await expect(preview).toBeVisible();
    const seen = await measure(page, '.brand:visible .wordmark .note', 'color');
    expect(seen.contrast).toBeGreaterThanOrEqual(4.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}
