import type { Page } from '@playwright/test';

/**
 * Every size that words on the screen are drawn at, apart from titles in the serif and the initials that stand in for a photo.
 * The names in the phone's bottom bar are left out too: Mzizi sets them smaller on purpose, and mobile-dock.spec.ts holds them to its size.
 * One scale for the whole app: a chat set larger than the app around it is what this catches.
 */
export const sizesOnScreen = (page: Page) =>
  page.evaluate(() => {
    const found: Record<string, string> = {};
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const el = n.parentElement!;
      const words = n.textContent!.trim();
      if (!words || el.closest('script, style, noscript, svg, [data-slot="profile-photo"], [data-slot="bottom-nav-label"]') || !el.checkVisibility({ visibilityProperty: true })) continue;
      const css = getComputedStyle(el);
      if (!css.fontFamily.includes('Serif')) found[css.fontSize] ??= words.slice(0, 40);
    }
    return found;
  });

/** Every width an icon is drawn at: 16px beside a note, 20px beside words, 24px alone in a bar, and nothing else. */
export const iconsOnScreen = (page: Page) =>
  page.evaluate(() => {
    const found: Record<string, string> = {};
    for (const el of document.querySelectorAll('svg[data-slot="icon"]')) {
      if (!el.checkVisibility({ visibilityProperty: true }) || el.closest('[data-slot="profile-photo"]')) continue;
      const near = el.closest('[id], button, summary, article');
      found[getComputedStyle(el).inlineSize] ??= near ? near.id || near.className || near.tagName : 'icon';
    }
    return found;
  });

/** Words drawn in monospace that are not code or a key to press. */
export const monospaceOnScreen = (page: Page) =>
  page.evaluate(() =>
    [...document.body.querySelectorAll<HTMLElement>('*:not(code, pre, kbd, code *, pre *, script, style, svg, svg *)')]
      .filter((el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()) && el.checkVisibility({ visibilityProperty: true }) && /mono/i.test(getComputedStyle(el).fontFamily))
      .map((el) => el.textContent!.trim().slice(0, 40)),
  );
