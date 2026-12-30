import { expect, test, type Page } from '@playwright/test';
import { ask, begin, newChat, openChat, openChats } from './helpers';

// A new release's service worker takes over at once. While the page is in view it says so (the "new version" popup) and does
// not reload under the person; once the page goes to the background (or they choose Update now) it reloads ONCE, not while
// something is being written, and never in a loop. The e2e server turns /__sw/bump into "a new release" (it changes sw.js).

// Each test waits through a real worker install, a takeover and a guard window: allow for a loaded CI machine.
test.beforeEach(() => test.setTimeout(60_000));
// Leave nothing running behind the test: a worker that is mid-takeover can hold the browser context open on teardown.
test.afterEach(async ({ page }) => {
  await page
    .evaluate(async () => {
      for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
    })
    .catch(() => {});
  await page.close().catch(() => {});
});

const controlled = (page: Page) =>
  page.waitForFunction(() => !!navigator.serviceWorker.controller, undefined, { timeout: 15_000 });

/** Mark this page load, so a reload shows up as the mark disappearing. */
const mark = (page: Page, name: string) => page.evaluate((n) => ((window as unknown as Record<string, boolean>)[n] = true), name);
// A page that is navigating away throws on evaluate: that IS the reload, so it reads as "mark gone".
const marked = (page: Page, name: string) =>
  page.evaluate((n) => !!(window as unknown as Record<string, boolean>)[n], name).catch(() => false);

/** The person switches away from the app: the page goes to the background, which is when a waiting update applies. */
const background = (page: Page) =>
  page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });

/** Publish a new release and ask for it, as the periodic check would. */
async function release(page: Page) {
  const base = new URL(page.url()).origin;
  expect((await page.request.get(`${base}/__sw/bump`)).ok()).toBe(true);
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration('/chat/');
    await reg?.update();
  });
}

test('a new release shows the popup and waits while in view, then reloads exactly once in the background', async ({ page }) => {
  await openChat(page);
  await begin(page);
  await controlled(page);
  await mark(page, 'before');
  await release(page);
  await expect(page.locator('#update-note')).toBeVisible({ timeout: 15_000 }); // the popup: a new version is available
  await page.waitForTimeout(2000);
  expect(await marked(page, 'before'), 'nothing reloads under the person while the page is in view').toBe(true);
  await background(page);
  await expect.poll(() => marked(page, 'before'), { timeout: 15_000 }).toBe(false); // reloaded
  await expect(page.locator('#q')).toBeVisible();
  await controlled(page);
  // The reload is recorded, and the page that came back is the new release's: its worker is the one in charge.
  expect(await page.evaluate(() => sessionStorage.getItem('shamwari.updateReload'))).not.toBeNull();
  // Exactly once: the fresh page is not reloaded again by the takeover that caused it.
  await mark(page, 'after');
  await page.waitForTimeout(3000);
  expect(await marked(page, 'after')).toBe(true);
});

test('LOOP GUARD: a second release right after an update reload does not reload the page at once (it waits out the guard window)', async ({ page }) => {
  await openChat(page);
  await begin(page);
  await controlled(page);
  await mark(page, 'first');
  await release(page);
  await expect(page.locator('#update-note')).toBeVisible({ timeout: 15_000 });
  await background(page);
  await expect.poll(() => marked(page, 'first'), { timeout: 15_000 }).toBe(false);
  await controlled(page);
  await mark(page, 'second');
  await release(page); // another takeover inside the guard window
  await expect(page.locator('#update-note')).toBeVisible({ timeout: 15_000 });
  await background(page);
  await page.waitForTimeout(4000);
  expect(await marked(page, 'second'), 'the page stayed put').toBe(true);
});

test('NEVER MID-DRAFT: a release waits while there is text in the question box, and reloads once it is cleared', async ({ page }) => {
  await openChat(page);
  await begin(page);
  await controlled(page);
  await page.locator('#q').fill('a question I am still writing');
  await mark(page, 'draft');
  await release(page);
  await expect(page.locator('#update-note')).toBeVisible({ timeout: 15_000 });
  await background(page); // even in the background, a draft holds the reload back
  await page.waitForTimeout(4000); // plenty of time for the takeover
  expect(await marked(page, 'draft'), 'not reloaded while writing').toBe(true);
  await expect(page.locator('#q')).toHaveValue('a question I am still writing');
  await page.locator('#q').fill('');
  await expect.poll(() => marked(page, 'draft'), { timeout: 15_000 }).toBe(false); // right after it settles
});

test('a release also waits for a draft in a different chat', async ({ page }) => {
  await openChat(page);
  await begin(page);
  await ask(page, 'Source draft chat');
  await expect(page.locator('article.msg.bot:not(.pending)')).toHaveCount(1);
  await controlled(page);
  await page.locator('#q').fill('Unsent source draft');
  await newChat(page);
  await expect(page.locator('#q')).toHaveValue('');
  await mark(page, 'hiddenDraft');
  await release(page);
  await expect(page.locator('#update-note')).toBeVisible({ timeout: 15_000 });
  await background(page);
  await page.waitForTimeout(4000);
  expect(await marked(page, 'hiddenDraft'), 'not reloaded while another chat has a draft').toBe(true);
  await openChats(page);
  await page.locator('#history-list button.chat-row', { hasText: 'Source draft chat' }).click();
  await expect(page.locator('#q')).toHaveValue('Unsent source draft');
  await page.locator('#q').fill('');
  await expect.poll(() => marked(page, 'hiddenDraft'), { timeout: 15_000 }).toBe(false);
});

test('a question sent while a release is waiting is not lost: it is on the device after the reload', async ({ page }) => {
  await openChat(page);
  await begin(page);
  await controlled(page);
  await page.locator('#q').fill('Is everyone equal under the law?');
  await mark(page, 'sending');
  await release(page);
  await expect(page.locator('#update-note')).toBeVisible({ timeout: 15_000 });
  await background(page);
  await page.waitForTimeout(3000); // the takeover has happened; the reload is waiting for the box to be empty
  expect(await marked(page, 'sending')).toBe(true);
  await page.locator('#q').press('Enter'); // clears the box AND starts the ask: the page must not reload in between
  await expect.poll(() => marked(page, 'sending'), { timeout: 20_000 }).toBe(false); // reloaded, once the answer has settled
  await expect(page.locator('#log')).toContainText('Is everyone equal under the law?'); // kept on the device
  await expect(page.locator('.cite-link').first()).toBeVisible(); // and so is its answer, with its citation
});

test('"Update now" in the popup reloads at once, onto the new release', async ({ page }) => {
  await openChat(page);
  await begin(page);
  await controlled(page);
  await mark(page, 'now');
  await release(page);
  await page.locator('#update-now').click({ timeout: 15_000 });
  await expect.poll(() => marked(page, 'now'), { timeout: 15_000 }).toBe(false);
  await expect(page.locator('#q')).toBeVisible();
});
