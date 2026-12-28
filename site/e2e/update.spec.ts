import { expect, test } from '@playwright/test';
import { openAccount, openChat } from './helpers';

// The person can tell which version they run and ask for the latest: Settings shows the release with this build's
// fingerprint (so two builds never read the same), and "Check for updates" says whether there is a newer one.

test('Settings shows this build\'s version and "Check for updates" says it is the latest', async ({ page }) => {
  await openChat(page);
  await openAccount(page);
  // "v0.4.0 · 1a2b3c4d" for a released build, "v0.4.0+3 · 1a2b3c4d" for the third merge after it, or the fingerprint
  // alone where no release could be found (scripts/release-version.mjs). Never a made-up number.
  await expect(page.locator('[data-current-version]')).toHaveText(/^(v\d+\.\d+\.\d+(\+\d*)? · )?[0-9a-f]{8}$/);
  const check = page.locator('#check-update');
  await expect(check).toBeVisible();
  await check.click();
  await expect(page.locator('[data-update-status="latest"]')).toBeVisible();
  await expect(page.locator('[data-update-status="latest"]')).toHaveText('You have the latest version.');
  await expect(page.locator('[data-update-status="failed"]')).toBeHidden();
});

test('when a new release takes over, a popup says so with Update now and Later, and nothing reloads under the person', async ({ page }) => {
  await openChat(page);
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

test('"Update now" reloads the page', async ({ page }) => {
  await openChat(page);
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

// Every merge deploys the app again, also one that changes nothing in it: the same app under a later release number is not an
// update, and a different app is. The page is given a label of its own here; its worker reads the real one from its cache.
for (const [what, relabel, shown] of [
  ['the same app under a later release number is not offered as an update', (label: string) => `v99.0.0+1 · ${label.split(' · ').pop()}`, false],
  ['a different app is offered as an update', () => 'v99.0.0+1 · 00000000', true],
] as const) {
  test(what, async ({ page }) => {
    let label = '';
    await page.route('**/chat/', async (route) => {
      const res = await route.fetch();
      const body = (await res.text()).replace(/(name="shamwari-build" content=")([^"]+)/, (_, before: string, real: string) => before + (label = relabel(real)));
      await route.fulfill({ response: res, body });
    });
    await openChat(page);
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
    if (shown) await expect(page.locator('#update-note')).toBeVisible();
    else {
      await page.waitForTimeout(500);
      await expect(page.locator('#update-note')).toBeHidden();
    }
  });
}
