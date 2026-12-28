import { expect, test, type Page } from '@playwright/test';
import { openAccount, openChat, openChats, openPrivacy } from './helpers';

// The account row at the foot of the drawer, and the links Settings holds.

/**
 * Any CSS colour (rgb, oklab, color-mix results...) as 8-bit sRGB: the browser itself paints it on a canvas and the pixel
 * is read back. A computed `color-mix()` is serialised as oklab(), so its numbers cannot be read as RGB channels.
 */
const toRgb = (page: Page, colour: string) =>
  page.evaluate((c) => {
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.fillStyle = '#000';
    ctx.fillStyle = c;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2]] as [number, number, number];
  }, colour);

/** WCAG contrast ratio of two sRGB colours. */
const ratio = (a: [number, number, number], b: [number, number, number]) => {
  const lum = ([r, g, bl]: [number, number, number]) => {
    const [R, G, B] = [r, g, bl].map((v) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * R + 0.7152 * G + 0.0722 * B;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test('the account row is a quiet text row, not a button: no button chrome, 45px, 7:1 in light and in dark, hover and focus are clear', async ({ page }) => {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await openChat(page);
    await openChats(page);
    await page.mouse.move(0, 0); // not over the row: a hovered row is filled
    const r = page.locator('#open-settings');
    await expect(r).toHaveText('Settings');
    await expect(r).not.toHaveClass(/\bbtn\b/);
    const rest = await r.evaluate((el) => {
      const c = getComputedStyle(el);
      return { bg: c.backgroundColor, border: parseFloat(c.borderTopWidth), color: c.color, height: el.getBoundingClientRect().height };
    });
    expect(rest.bg, 'no fill').toBe('rgba(0, 0, 0, 0)');
    expect(rest.border, 'no outline').toBe(0);
    expect(rest.height, 'the 45px hit region on touch').toBeGreaterThanOrEqual(45);
    const surface = await toRgb(page, await page.locator('[data-slot="app-sidebar"]').evaluate((el) => getComputedStyle(el).backgroundColor));
    expect(ratio(await toRgb(page, rest.color), surface), scheme).toBeGreaterThanOrEqual(7);
    await r.hover();
    const hovered = await r.evaluate((el) => ({ bg: getComputedStyle(el).backgroundColor, color: getComputedStyle(el).color }));
    expect(hovered.bg).not.toBe('rgba(0, 0, 0, 0)');
    expect(ratio(await toRgb(page, hovered.color), await toRgb(page, hovered.bg)), `hover in ${scheme}`).toBeGreaterThanOrEqual(7);
    // Focus by keyboard, so it is :focus-visible and the page's ring is on it.
    await page.locator('#side-new').focus();
    await page.keyboard.press('Shift+Tab');
    await expect(r).toBeFocused();
    expect(await r.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('solid');
    expect(parseFloat(await r.evaluate((el) => getComputedStyle(el).outlineWidth))).toBeGreaterThanOrEqual(2);
  }
});

test('Use the API and the disclaimer are rows in Settings, with their real addresses', async ({ page }) => {
  await openChat(page);
  await openAccount(page);
  await expect(page.getByRole('link', { name: 'Use the API' })).toHaveAttribute('href', 'https://platform.nyuchi.com');
  await openPrivacy(page);
  await expect(page.getByRole('link', { name: 'Disclaimer and privacy' })).toHaveAttribute('href', '/chat/disclaimer/');
});

test('a long chat title wraps inside the drawer instead of widening it', async ({ page }) => {
  await openChat(page);
  await openChats(page);
  await page.evaluate(() => {
    const list = document.querySelector('#history-list')!;
    for (const title of ['An extremely long chat title that goes on and on about the Constitution and the rights of every person in Zimbabwe', 'Unbroken' + 'x'.repeat(80)]) {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.className = 'btn link';
      b.textContent = title;
      li.append(b);
      list.append(li);
    }
    (document.querySelector('#side-chats') as HTMLElement).hidden = false;
  });
  const m = await page.evaluate(() => {
    const el = document.querySelector('.chats') as HTMLElement;
    const side = document.querySelector('#chat-sidebar') as HTMLElement;
    return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, sideRight: side.getBoundingClientRect().right, maxRight: Math.max(...[...document.querySelectorAll('#history-list button.chat-row')].map((b) => b.getBoundingClientRect().right)) };
  });
  expect(m.scrollWidth, 'nothing in the drawer scrolls sideways').toBeLessThanOrEqual(m.clientWidth);
  expect(m.maxRight, 'every title ends inside the drawer').toBeLessThanOrEqual(m.sideRight);
});
