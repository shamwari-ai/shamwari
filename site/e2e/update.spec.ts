import { expect, test, type Page } from '@playwright/test';
import { begin, openAccount, openChat } from './helpers';

// The person can tell which version they run and ask for the latest: Settings shows the release with this build's
// fingerprint (so two builds never read the same), and "Check for updates" says whether there is a newer one.

test('Settings shows this build\'s version and "Check for updates" says it is the latest', async ({ page }) => {
  await openChat(page);
  await begin(page);
  await openAccount(page, 'version');
  // "v0.4.0 · 1a2b3c4d" for a released build, "v0.4.0+3 · 1a2b3c4d" for the third merge after it, or the fingerprint
  // alone where no release could be found (scripts/release-version.mjs). Never a made-up number.
  await expect(page.locator('#settings-page [data-current-version]')).toHaveText(/^(v\d+\.\d+\.\d+(\+\d*)? · )?[0-9a-f]{8}$/);
  const check = page.locator('#check-update');
  await expect(check).toBeVisible();
  await check.click();
  await expect(page.locator('#update-status')).toHaveText('You have the latest version.');
});

test('"Check for updates" on the Settings page moves the app to the new release, with nothing more to press', async ({ page }) => {
  await openChat(page);
  await begin(page);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await openAccount(page, 'version');
  await page.evaluate(() => ((window as unknown as { stay: boolean }).stay = true));
  await page.request.get(`${new URL(page.url()).origin}/__sw/bump`);
  await page.locator('#check-update').click();
  await expect.poll(() => page.evaluate(() => !!(window as unknown as { stay?: boolean }).stay).catch(() => true), { timeout: 20_000 }).toBe(false);
  await expect(page.locator('#check-update')).toBeVisible(); // back on the same page
  await expect(page.locator('#update-note')).toBeHidden();
});

test('"Check for updates" with a draft in the question box says what it is waiting for, and keeps the draft', async ({ page }) => {
  await openChat(page);
  await begin(page);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.locator('#q').fill('still writing this');
  await openAccount(page, 'version');
  await page.request.get(`${new URL(page.url()).origin}/__sw/bump`);
  await page.locator('#check-update').click();
  await expect(page.locator('#update-status')).toHaveText('Finish or clear your draft and pending attachments before updating.', { timeout: 20_000 });
  await expect(page.locator('#q')).toHaveValue('still writing this');
});

test('an update that cannot be fetched is not left saying it is on its way', async ({ page, context }) => {
  await openChat(page);
  await begin(page);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await openAccount(page, 'version');
  await page.request.get(`${new URL(page.url()).origin}/__sw/bump`);
  // One file of the new release answers 401, as all of them do once the sign-in has ended.
  await context.route('**/chat/disclaimer/', (route) => route.fulfill({ status: 401, body: '' }));
  await page.locator('#check-update').click();
  await expect(page.locator('#update-status')).toHaveText('Could not check for updates. Try again when you are online.', { timeout: 20_000 });
});

for (const where of ['settings', 'projects', 'plugins']) {
  test(`the update card shows on the ${where} page too, inside the screen`, async ({ page }) => {
    await openChat(page);
    await begin(page);
    await page.evaluate((to) => (location.hash = to), where);
    await expect(page.locator('.dock')).toBeHidden();
    await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new Event('controllerchange')));
    await expect(page.locator('#update-now')).toBeInViewport({ ratio: 1 });
  });
}

test('when a new release takes over, a popup says so with Update now and Later, and nothing reloads under the person', async ({ page }) => {
  await openChat(page);
  await begin(page);
  const toast = page.locator('#update-note');
  await expect(toast).toBeHidden();
  // What the browser does when a new release's worker takes over this page (sw.js: skipWaiting + clients.claim).
  await page.evaluate(() => {
    (window as unknown as { stay: boolean }).stay = true;
    navigator.serviceWorker.dispatchEvent(new Event('controllerchange'));
  });
  await expect(toast).toBeVisible();
  await expect(toast).toContainText('A new Shamwari is ready');
  await expect(toast).toContainText('Your chats stay as they are.');
  await expect(toast.getByRole('button', { name: 'Update now' })).toBeVisible();
  // In view, it waits for the person: the page has not reloaded.
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as unknown as { stay?: boolean }).stay)).toBe(true);
  await toast.getByRole('button', { name: 'Later' }).click();
  await expect(toast).toBeHidden();
});

test('an app that is only just opening moves to the new release by itself, once', async ({ page }) => {
  await openChat(page);
  const takeover = () =>
    page.evaluate(() => {
      (window as unknown as { stay: boolean }).stay = true;
      navigator.serviceWorker.dispatchEvent(new Event('controllerchange'));
    });
  const stayed = () => page.evaluate(() => !!(window as unknown as { stay?: boolean }).stay).catch(() => false);
  await takeover();
  await expect.poll(stayed).toBe(false);
  await page.waitForSelector('html[data-ready="true"]');
  await expect(page.locator('#update-note')).toBeHidden();
  // Another one straight after: never a loop, so this time it asks.
  await takeover();
  await expect(page.locator('#update-note')).toBeVisible();
  expect(await stayed()).toBe(true);
});

test('"Update now" reloads the page', async ({ page }) => {
  await openChat(page);
  await begin(page);
  await page.evaluate(() => {
    (window as unknown as { stay: boolean }).stay = true;
    navigator.serviceWorker.dispatchEvent(new Event('controllerchange'));
  });
  await page.locator('#update-now').click();
  await page.waitForSelector('html[data-ready="true"]');
  expect(await page.evaluate(() => (window as unknown as { stay?: boolean }).stay)).toBeUndefined();
});

for (const scheme of ['light', 'dark'] as const) {
  test('the update prompt has centered, padded actions at 320px (' + scheme + ')', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await page.emulateMedia({ colorScheme: scheme });
    await openChat(page);
    await begin(page);
    await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new Event('controllerchange')));
    for (const action of await page.locator('#update-note button').all()) {
      await expect(action).toBeVisible();
      const style = await action.evaluate((el) => {
        const c = getComputedStyle(el);
        return { align: c.justifyContent, textAlign: c.textAlign, padding: parseFloat(c.paddingInlineStart), height: el.getBoundingClientRect().height };
      });
      expect(style.align).toBe('center');
      expect(style.textAlign).toBe('center');
      expect(style.padding).toBeGreaterThanOrEqual(14);
      // The 45px floor, with the suite's 0.1px allowance: the browser can report 44.99997 for a 45px button.
      expect(style.height).toBeGreaterThanOrEqual(44.9);
    }
    expect(await page.locator('#update-note').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  });
}

/** The page arrives with another build's label, as an old copy would; its worker reads the real one from its cache. */
const stale = (page: Page, relabel: (real: string) => string) =>
  page.route('**/chat/', async (route) => {
    const res = await route.fetch();
    const body = (await res.text()).replace(/(name="shamwari-build" content=")([^"]+)/, (_, before: string, real: string) => before + relabel(real));
    await route.fulfill({ response: res, body });
  });

// Every merge deploys the app again, also one that changes nothing in it: the same app under a later release number is not an
// update, and a different app is. The page is given a label of its own here; its worker reads the real one from its cache.
test('the same app under a later release number is not offered as an update', async ({ page }) => {
  let label = '';
  await stale(page, (real) => (label = `v99.0.0+1 · ${real.split(' · ').pop()}`));
  await openChat(page);
  await begin(page);
  expect(label).toContain('v99.0.0+1');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  // The worker has answered with the build it holds, and the page has had time to compare.
  const running = await page.evaluate(
    () =>
      new Promise<string>((done) => {
        const ch = new MessageChannel();
        ch.port1.onmessage = (e) => done(String(e.data));
        navigator.serviceWorker.controller!.postMessage('version', [ch.port2]);
      }),
  );
  expect(running).toMatch(/[0-9a-f]{8}$/);
  expect(running).not.toContain('v99.0.0');
  await page.waitForTimeout(500);
  await expect(page.locator('#update-note')).toBeHidden();
});

test('a different app is an update: a page that opened on an old one moves to the one its worker holds', async ({ page }) => {
  await stale(page, () => 'v99.0.0+1 · 00000000');
  await page.addInitScript((k) => localStorage.setItem('shamwari.devkey', k), 'sk_shamwari_mock_ok');
  await page.goto('/chat/');
  const build = page.locator('meta[name="shamwari-build"]');
  await expect(build).not.toHaveAttribute('content', /^v99/, { timeout: 15_000 });
  await page.waitForSelector('html[data-ready="true"]');
  await expect(page.locator('#update-note')).toBeHidden();
});
