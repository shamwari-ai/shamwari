import { expect, test, type Page } from '@playwright/test';
import { backToChat, closeChats, openAccount, openChats } from '../e2e/helpers';
import { iconsOnScreen, sizesOnScreen } from '../e2e/type-scale';

// Mukoko sign-in (WorkOS access token) against a STAND-IN for the session Worker and
// the mock gateway. The flag is a build setting and is off in the normal build.
const STUB = 'http://127.0.0.1:4323/__stub/auth';
const MOCK = 'http://127.0.0.1:8789';
const VALID = 'eyJhbGciOiJSUzI1NiJ9.valid-secret-payload.sig';
const EXPIRED = 'eyJhbGciOiJSUzI1NiJ9.expired.sig';

/** An access token that names a person (the page reads only `sub`, to choose whose store of messages to open). */
const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const tokenFor = (sub: string) => `eyJhbGciOiJSUzI1NiJ9.${b64url({ sub })}.sig`;

/** Sign out through its page in Settings: keeping the messages is the default, deleting them is a choice made there. */
async function signOut(page: Page, opts: { alsoDelete?: boolean } = {}) {
  await openAccount(page, 'sign-out');
  await expect(page.locator('#signout-delete')).not.toBeChecked(); // keep is the default
  if (opts.alsoDelete) await page.locator('#signout-delete').check();
  await page.locator('#signout-confirm').click();
}

const steer = (page: Page, body: object) => page.request.post(STUB, { data: body });
const state = async (page: Page) => (await page.request.get(STUB)).json() as Promise<{ tokenCalls: number; logoutCalls: number; session: boolean }>;
const seen = async (page: Page) => ((await (await page.request.get(`${MOCK}/__seen`)).json()) as { seen: string[] }).seen;
const reset = (page: Page) => page.request.delete(`${MOCK}/__seen`);

async function open(page: Page) {
  await page.goto('/chat/');
  await page.waitForSelector('html[data-ready="true"]');
  await page.waitForSelector('html[data-auth-ready="true"]'); // the silent start-up renewal has answered
}
const ask = async (page: Page, text: string) => {
  await page.locator('#q').fill(text);
  await page.locator('#send').click();
};

/** As if the page had just been sent to the hosted sign-in and come back without a session: the sign-in screen stays. */
const justSentToSignIn = (page: Page) => page.addInitScript(() => sessionStorage.setItem('shamwari.signin.hop', String(Date.now())));
const SIGNIN_SCREEN_ONLY = async (page: Page) => {
  await expect(page.locator('#auth')).toBeVisible();
  for (const sel of ['#thread', '#q', '#send', '#scope', '#log', '[data-slot="app-topbar"]', '.dock']) await expect(page.locator(sel), sel).toBeHidden();
  await expect(page.getByText('Sign in to ask')).toHaveCount(0);
  expect(await page.getByRole('button').filter({ visible: true }).count()).toBe(1); // one primary button, nothing else to press
};

test.beforeEach(async ({ page }) => {
  await reset(page);
  await steer(page, { session: true, tokens: [VALID] });
});

test('the flag changes the sign-in screen: Mukoko is real, the developer key is gone, and it is a whole screen', async ({ page }) => {
  await steer(page, { session: false });
  await justSentToSignIn(page);
  await open(page);
  await expect(page.locator('html')).toHaveAttribute('data-auth', 'mukoko');
  await SIGNIN_SCREEN_ONLY(page);
  expect(await page.locator('#auth').boundingBox()).toMatchObject({ x: 0, y: 0, width: 360, height: 640 });
  await expect(page.getByRole('button', { name: 'Sign in with Mukoko' })).toBeEnabled();
  await expect(page.locator('#key')).toHaveCount(0);
  await expect(page.locator('#mukoko-soon')).toBeHidden();
});

test('signed in by the session cookie, it asks with the token as Bearer and gets an answer with citations', async ({ page }) => {
  await open(page);
  await expect(page.locator('#auth')).toBeHidden();
  await ask(page, 'Is everyone equal under the law?');
  await expect(page.locator('.cite').first()).toBeVisible();
  expect(await seen(page)).toEqual([`Bearer ${VALID}`.replace('Bearer ', '')]);
});

test('a brand new person whose account is not ready yet is told so, and the question is kept and goes when it is', async ({ page }) => {
  let ready = false;
  await page.route(`${MOCK}/v1/chat/completions`, (route) => {
    if (ready || route.request().method() === 'OPTIONS') return route.fallback();
    return route.fulfill({ status: 403, headers: { 'Access-Control-Allow-Origin': '*' }, json: { error: 'not_provisioned', reason: 'no_person_id' } });
  });
  await open(page);
  await ask(page, 'Is everyone equal under the law?');
  await expect(page.getByText('We are still setting up your account.')).toBeVisible();
  await expect(page.getByText('This key is not allowed')).toHaveCount(0);
  ready = true;
  await page.getByRole('button', { name: 'Send now' }).click();
  await expect(page.locator('.cite').first()).toBeVisible();
  await expect(page.getByText('We are still setting up your account.')).toHaveCount(0);
});

test('the token is never persisted anywhere the page can read', async ({ page }) => {
  await open(page);
  await ask(page, 'Is everyone equal under the law?');
  await expect(page.locator('.cite').first()).toBeVisible();

  const everything = await page.evaluate(async () => {
    const out: Record<string, unknown> = {};
    out.local = { ...localStorage };
    out.session = { ...sessionStorage };
    out.cookie = document.cookie;
    const dbs = (await indexedDB.databases?.()) ?? [];
    const rows: unknown[] = [];
    for (const d of dbs) {
      await new Promise<void>((done) => {
        const open = indexedDB.open(d.name!);
        open.onsuccess = () => {
          const db = open.result;
          const names = [...db.objectStoreNames];
          if (!names.length) return done();
          const tx = db.transaction(names);
          let left = names.length;
          for (const n of names) {
            const all = tx.objectStore(n).getAll();
            all.onsuccess = () => {
              rows.push(all.result);
              if (--left === 0) done();
            };
          }
        };
        open.onerror = () => done();
      });
    }
    out.indexedDB = rows;
    const cached: string[] = [];
    for (const name of await caches.keys()) {
      for (const req of await (await caches.open(name)).keys()) cached.push(req.url);
    }
    out.caches = cached;
    return out;
  });
  const blob = JSON.stringify(everything);
  expect(blob).not.toContain('eyJ');
  expect(blob).not.toContain('valid-secret-payload');
  // The one thing kept is a non-secret yes/no.
  expect((everything.local as Record<string, string>)['shamwari.mukoko.hint']).toBe('1');
});

test('sign-out clears the token, ends the session, and the next ask needs a sign-in', async ({ page }) => {
  await open(page);
  await signOut(page);

  await SIGNIN_SCREEN_ONLY(page);
  await expect(page.locator('#signin-note')).toContainText('Signed out'); // said on the sign-in screen, where the person is looking
  expect((await state(page)).logoutCalls).toBe(1);
  // Nothing was sent, there is no chat left to type in, and it did not quietly sign itself back in from the old cookie.
  expect(await seen(page)).toEqual([]);
  expect((await state(page)).session).toBe(false);
});

test('a 401 triggers exactly one silent refresh, then the ask succeeds', async ({ page }) => {
  await steer(page, { session: true, tokens: [EXPIRED, VALID] });
  await open(page); // takes the first token (the one the gateway will refuse)
  const before = (await state(page)).tokenCalls;
  await reset(page);

  await ask(page, 'Is everyone equal under the law?');
  await expect(page.locator('.cite').first()).toBeVisible();
  expect(await seen(page)).toEqual([EXPIRED, VALID]); // refused once, repeated once with the new token
  expect((await state(page)).tokenCalls - before).toBe(1); // exactly one silent refresh
  await expect(page.locator('#auth')).toBeHidden();
});

test('if the refresh is refused too, it goes to sign-in and does not loop', async ({ page }) => {
  await steer(page, { session: true, tokens: [EXPIRED] });
  await open(page);
  const before = (await state(page)).tokenCalls;
  await reset(page);
  await steer(page, { session: true, tokens: [EXPIRED], tokenStatus: 401 }); // the session has ended

  await ask(page, 'hello');
  await expect(page.locator('#auth')).toBeVisible();
  await expect(page.locator('#mukoko-signin')).toBeFocused();
  expect((await seen(page)).length).toBe(1); // one refused ask, no second try
  await page.waitForTimeout(500);
  expect((await state(page)).tokenCalls).toBeGreaterThan(0);
  expect((await seen(page)).length).toBe(1); // still no loop
  void before;
});

test('the Mukoko button starts sign-in on the Worker, which the service worker must not answer from cache', async ({ page }) => {
  await steer(page, { session: false });
  await justSentToSignIn(page);
  await open(page);
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await steer(page, { session: false });
  await page.reload();
  await page.waitForSelector('html[data-auth-ready="true"]');
  await page.getByRole('button', { name: 'Sign in with Mukoko' }).click();
  await page.waitForURL('**/chat/');
  // The login route set the session: the shell the service worker serves is the SAME page,
  // so the only proof it reached the network is the state the stub recorded.
  expect((await state(page)).session).toBe(true);
});

test('signing out keeps the messages on this device by default, and says they are not encrypted', async ({ page }) => {
  await steer(page, { session: true, tokens: [tokenFor('user-A')] });
  await open(page);
  await ask(page, 'Is everyone equal under the law?');
  await expect(page.locator('.cite').first()).toBeVisible();
  await openAccount(page, 'sign-out');
  await expect(page.locator('#settings-page')).toContainText('not encrypted');
  await expect(page.locator('#settings-page')).toContainText('Also delete messages from this device');
  await backToChat(page);
  await expect(page.locator('#log article')).not.toHaveCount(0); // leaving the page signs nothing out
  await signOut(page);
  await expect(page.locator('#signin-note')).toContainText('stay on this device');
  await expect(page.locator('#log article')).toHaveCount(0); // not on screen for the next person
  // The same person signs in again: their messages are there.
  await steer(page, { session: true, tokens: [tokenFor('user-A')] });
  await page.goto('/chat/');
  await page.waitForSelector('html[data-auth-ready="true"]');
  await expect(page.locator('article.msg.user')).toContainText('Is everyone equal');
});

test('another person signing in on the same device does not read them; the first person still has them', async ({ page }) => {
  await steer(page, { session: true, tokens: [tokenFor('user-A')] });
  await open(page);
  await ask(page, 'Is everyone equal under the law?');
  await expect(page.locator('.cite').first()).toBeVisible();
  await signOut(page);

  await steer(page, { session: true, tokens: [tokenFor('user-B')] });
  await page.goto('/chat/');
  await page.waitForSelector('html[data-auth-ready="true"]');
  await expect(page.locator('#log article')).toHaveCount(0);
  await openChats(page);
  await expect(page.locator('#history-list button')).toHaveCount(0);
  await expect(page.getByText('Is everyone equal')).toHaveCount(0);
  await closeChats(page); // the page behind an open drawer is inert
  await ask(page, 'Question from B');
  await expect(page.locator('.cite').first()).toBeVisible();
  await signOut(page);

  await steer(page, { session: true, tokens: [tokenFor('user-A')] });
  await page.goto('/chat/');
  await page.waitForSelector('html[data-auth-ready="true"]');
  await expect(page.locator('article.msg.user')).toContainText('Is everyone equal');
  await expect(page.getByText('Question from B')).toHaveCount(0);
});

test('chats from before stores were per person go to the first person who signs in, not to the next', async ({ page }) => {
  // A device from before this change: its chats are in the unowned store (the one developer-key mode uses).
  await steer(page, { session: true, tokens: [VALID] }); // a token that names nobody: the unowned store stays in use
  await open(page);
  await ask(page, 'Old question');
  await expect(page.locator('.cite').first()).toBeVisible();
  await signOut(page);
  await steer(page, { session: true, tokens: [tokenFor('user-A')] });
  await page.goto('/chat/');
  await page.waitForSelector('html[data-auth-ready="true"]');
  await expect(page.locator('article.msg.user')).toContainText('Old question'); // adopted by the first person
  await signOut(page);
  await steer(page, { session: true, tokens: [tokenFor('user-B')] });
  await page.goto('/chat/');
  await page.waitForSelector('html[data-auth-ready="true"]');
  await expect(page.getByText('Old question')).toHaveCount(0);
});

test('when the session has ended by the time the page loads, the previous person\'s chats are not left on the page', async ({ page }) => {
  await steer(page, { session: true, tokens: [tokenFor('user-A')] });
  await open(page);
  await ask(page, 'Is everyone equal under the law?');
  await expect(page.locator('.cite').first()).toBeVisible();
  await steer(page, { session: false, tokenStatus: 401 }); // the session ended while the page was closed
  await page.goto('/chat/?signin=failed'); // stay on the sign-in screen, no redirect
  await page.waitForSelector('html[data-auth-ready="true"]');
  await expect(page.locator('#auth')).toBeVisible();
  await expect(page.getByText('Is everyone equal')).toHaveCount(0); // not even hidden in the page
  await steer(page, { session: true, tokens: [tokenFor('user-A')] });
  await page.goto('/chat/');
  await page.waitForSelector('html[data-auth-ready="true"]');
  await expect(page.locator('article.msg.user')).toContainText('Is everyone equal'); // still theirs, on the device
});

test('"Also delete messages from this device" removes them, and signing in again finds nothing', async ({ page }) => {
  await steer(page, { session: true, tokens: [tokenFor('user-A')] });
  await open(page);
  await ask(page, 'Is everyone equal under the law?');
  await expect(page.locator('.cite').first()).toBeVisible();
  await signOut(page, { alsoDelete: true });
  await expect(page.locator('#signin-note')).toContainText('removed from this device');
  await expect(page.locator('#log article')).toHaveCount(0);
  await steer(page, { session: true, tokens: [tokenFor('user-A')] });
  await page.goto('/chat/');
  await page.waitForSelector('html[data-auth-ready="true"]');
  await expect(page.locator('#log article')).toHaveCount(0);
  await openChats(page);
  await expect(page.locator('#history-list button')).toHaveCount(0);
});

test('signing out leaves the chat at once even when the sign-out request hangs', async ({ page }) => {
  await open(page);
  await ask(page, 'Is everyone equal under the law?');
  await expect(page.locator('.cite').first()).toBeVisible();
  await steer(page, { session: true, logoutDelayMs: 30_000 }); // the Worker never answers in time
  await signOut(page);
  await expect(page.locator('#signin-note')).toContainText('Signed out', { timeout: 3_000 });
  await expect(page.locator('#log article')).toHaveCount(0);
});

test('a question sent while the start-up renewal is still in flight waits for it and is not dropped', async ({ page }) => {
  await steer(page, { session: true, tokens: [VALID], tokenDelayMs: 1_500 });
  await page.goto('/chat/');
  await page.waitForSelector('html[data-ready="true"]'); // the renewal has been asked for, not answered
  await ask(page, 'Is everyone equal under the law?');
  await expect(page.locator('article.msg.bot:not(.pending) .cite').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('#auth')).toBeHidden();
});

test('a start-up renewal that fails on the network is not a sign-out: the question is kept and sent later', async ({ page }) => {
  await open(page); // signed in once, so the "signed in before" hint is set
  await steer(page, { session: true, tokenStatus: 503 }); // the Worker is unwell
  await page.reload();
  await page.waitForSelector('html[data-auth-ready="true"]');
  await expect(page.locator('#auth')).toBeHidden(); // still signed in as far as anyone knows
  await ask(page, 'Is everyone equal under the law?');
  await expect(page.locator('article.queued')).toBeVisible();
  await expect(page.locator('#auth')).toBeHidden();
  // The Worker recovers: the question goes out by itself.
  await steer(page, { session: true });
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('article.msg.bot:not(.pending) .cite').first()).toBeVisible({ timeout: 15_000 });
});

test('a failed sign-in sends the person back with a kind message on the sign-in screen, once', async ({ page }) => {
  await steer(page, { session: false });
  await page.goto('/chat/?signin=failed');
  await page.waitForSelector('html[data-ready="true"]');
  await expect(page.locator('#signin-failed')).toContainText('could not sign you in');
  await SIGNIN_SCREEN_ONLY(page); // and it does not bounce straight back to sign-in
  expect(new URL(page.url()).search).toBe(''); // the parameter is gone, so the message is said once
  // A reload is a new try: it goes to the hosted sign-in again, and does not repeat the old failure on the way.
  await page.route('**/auth/login', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><p id="hosted">HOSTED</p>' }));
  await page.reload();
  await expect(page.locator('#hosted')).toBeVisible();
});

test('a device whose session has ended goes straight to the hosted sign-in: no chat and no card on the way', async ({ page }) => {
  await steer(page, { session: false });
  // The hosted sign-in, stood in for: it records that it was reached and shows only itself.
  let reached = 0;
  await page.route('**/auth/login', (route) => {
    reached += 1;
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>hosted</title><p id="hosted">HOSTED SIGN-IN</p>' });
  });
  await page.goto('/chat/');
  await expect(page.locator('#hosted')).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/auth/login');
  expect(reached).toBe(1);
});

test('if that sign-in comes straight back signed out, it stops on the sign-in screen and does not loop', async ({ page }) => {
  await steer(page, { session: false });
  let reached = 0;
  await page.route('**/auth/login', (route) => {
    reached += 1;
    return route.fulfill({ status: 302, headers: { Location: '/chat/' } }); // back, still no session
  });
  await page.goto('/chat/');
  await page.waitForSelector('html[data-ready="true"]');
  await page.waitForSelector('html[data-auth-ready="true"]');
  await SIGNIN_SCREEN_ONLY(page);
  await page.waitForTimeout(800);
  expect(reached).toBe(1); // once, not forever
});

test('offline: a device that held a session opens the chat; one that did not sees the sign-in screen and says it is offline', async ({ page, context }) => {
  await page.goto('/chat/');
  await page.waitForSelector('html[data-auth-ready="true"]'); // signed in (the beforeEach session): the hint is set
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await context.setOffline(true);
  await page.reload();
  await page.waitForSelector('html[data-ready="true"]');
  await expect(page.locator('#auth')).toBeHidden();
  await expect(page.locator('#q')).toBeVisible();

  // No hint (never signed in on this device, or signed out): offline there is nothing to open, so the sign-in screen says so.
  await page.evaluate(() => localStorage.removeItem('shamwari.mukoko.hint'));
  await page.reload();
  await page.waitForSelector('html[data-ready="true"]');
  await expect(page.locator('#auth')).toBeVisible();
  await expect(page.locator('#signin-offline')).toBeVisible();
  await expect(page.locator('#q')).toBeHidden();
  expect(new URL(page.url()).pathname).toBe('/chat/'); // it did not try to leave for a page it cannot reach
});

test('the enabled Mukoko button no longer points at the "coming soon" text', async ({ page }) => {
  await steer(page, { session: false });
  await open(page);
  await expect(page.locator('#mukoko-signin')).not.toHaveAttribute('aria-describedby', /.+/);
});


test('while the first answer from the session is awaited, neither the sign-in nor the chat flashes', async ({ page }) => {
  await steer(page, { session: true, tokens: [VALID], tokenDelayMs: 1500 }); // a session, but no hint on this device
  await page.goto('/chat/');
  await page.waitForSelector('html[data-ready="true"]');
  await expect(page.locator('html')).toHaveAttribute('data-view', 'pending');
  await expect(page.locator('#auth')).toBeHidden();
  await expect(page.locator('#q')).toBeHidden();
  await page.waitForSelector('html[data-auth-ready="true"]');
  await expect(page.locator('html')).toHaveAttribute('data-view', 'app');
  await expect(page.locator('#q')).toBeVisible();
  await expect(page.locator('#auth')).toBeHidden();
});

const openProfile = async (page: Page) => {
  await openAccount(page);
  await page.locator('#settings-page [data-slot="mzizi-profile-card"]').getByRole('link').click();
  await expect(page.locator('#profile-page [data-page="profile"]')).toBeVisible();
};
/** Mzizi's profile card (N13 identity), at the top of the Profile page. */
const card = (page: Page) => page.locator('#profile-page [data-slot="mzizi-profile-card"]');

test('the Profile page opens on the profile card every Mukoko app shows: the name, the email and the initials', async ({ page }) => {
  await steer(page, { session: true, tokens: [tokenFor('user-A')], person: { name: 'Tendai Moyo', email: 'tendai@example.com' } });
  await open(page);
  await openProfile(page);
  await expect(card(page).getByRole('heading', { name: 'Tendai Moyo' })).toBeVisible();
  await expect(card(page).getByText('tendai@example.com')).toBeVisible();
  await expect(card(page).locator('[data-slot="profile-photo"]')).toHaveText('TM');
  // The shared look has arrived, and the card stays inside a 360px phone.
  expect(await card(page).evaluate((el) => getComputedStyle(el).borderTopLeftRadius)).toBe('21px');
  expect(await page.locator('#profile-page').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // A language change translates the page but never a person's name.
  await page.locator('#profile-page [data-slot="mzizi-profile-card"]').getByRole('link').click();
  await openAccount(page, 'language');
  await page.getByRole('radio', { name: 'ChiShona' }).check();
  await page.locator('#settings-page [data-slot="mzizi-profile-card"]').getByRole('link').click();
  await expect(card(page).getByRole('heading', { name: 'Tendai Moyo' })).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage })), 'kept in the page only').not.toContain('Tendai');
});

test('when the details cannot be read the card says "Your profile", in the chosen language, and Settings still works', async ({ page }) => {
  await steer(page, { session: true, tokens: [tokenFor('user-A')] });
  await open(page);
  await openProfile(page);
  await expect(card(page).getByRole('heading', { name: 'Your profile' })).toBeVisible();
  await page.locator('#profile-page [data-slot="mzizi-profile-card"]').getByRole('link').click();
  await openAccount(page, 'language');
  await page.getByRole('radio', { name: 'ChiShona' }).check();
  await page.locator('#settings-page [data-slot="mzizi-profile-card"]').getByRole('link').click();
  await expect(card(page).getByRole('heading', { name: 'Purofaira yako' })).toBeVisible();
});

test('after a sign-out the name is gone from the page', async ({ page }) => {
  await steer(page, { session: true, tokens: [tokenFor('user-A')], person: { name: 'Tendai Moyo', email: 'tendai@example.com' } });
  await open(page);
  await openProfile(page);
  await expect(card(page).getByRole('heading', { name: 'Tendai Moyo' })).toBeVisible();
  await signOut(page);
  await expect(page.locator('#auth')).toBeVisible();
  await expect(card(page).locator('h1')).toHaveText('Your profile');
  expect(await page.content()).not.toContain('Tendai');
});

test('the devices page lists where the person is signed in, signs another one out, and says so', async ({ page }) => {
  const at = new Date().toISOString();
  await steer(page, {
    session: true,
    tokens: [tokenFor('user-A')],
    devices: [
      { id: 'session_1', browser: 'Safari', os: 'iPhone', form: 'phone', current: true, lastActiveAt: at },
      { id: 'session_2', browser: 'Chrome', os: 'Windows', form: 'desktop', current: false, lastActiveAt: at },
    ],
  });
  await open(page);
  await openAccount(page);
  await page.locator('#settings-page [data-page="settings"]').getByRole('link', { name: 'Devices' }).click();
  const list = page.locator('#devices');
  await expect(list).toContainText('Safari on iPhone');
  await expect(list).toContainText('This device');
  await expect(list.getByRole('button'), 'this device leaves through Sign out').toHaveCount(1);
  await list.getByRole('button', { name: 'Sign out Chrome on Windows' }).click();
  await expect(list).not.toContainText('Chrome on Windows');
  await expect(page.locator('#devices-note')).toContainText('up to five hours');
});

test('when the device list cannot be loaded the page says so, and Try again loads it', async ({ page }) => {
  await steer(page, { session: true, tokens: [tokenFor('user-A')], devicesStatus: 503 });
  await open(page);
  await openAccount(page);
  await page.locator('#settings-page [data-page="settings"]').getByRole('link', { name: 'Devices' }).click();
  await expect(page.locator('#devices-note')).toContainText('could not be loaded');
  await steer(page, { session: true, devices: [{ id: 'session_1', browser: 'Firefox', os: 'Android', form: 'phone', current: true, lastActiveAt: new Date().toISOString() }] });
  await page.locator('#devices-retry').click();
  await expect(page.locator('#devices')).toContainText('Firefox on Android');
  await expect(page.locator('#devices-note')).toBeHidden();
});

test.describe('the usage page (docs/usage-limits.md)', () => {
  const report = {
    plan: 'free',
    windows: [
      { window: 'seven_hours', used: 30_000, limit: 60_000, resets_at: new Date(Date.now() + 3_600_000).toISOString() },
      { window: 'week', used: 60_000, limit: 240_000, resets_at: '2027-01-03T22:00:00.000Z' },
      { window: 'month', used: 60_000, limit: 600_000, resets_at: '2026-12-31T22:00:00.000Z' },
    ],
    models: [{ model: '@cf/zai-org/glm-5.3', answers: 12, tokens: 60_000 }],
  };
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization' };

  test('Usage shows what is used, what is left and the models, and asks again each time it is opened', async ({ page }) => {
    await steer(page, { session: true, tokens: [tokenFor('user-A')] });
    const keys: string[] = [];
    await page.route(`${MOCK}/v1/usage`, async (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      keys.push(route.request().headers().authorization ?? '');
      await route.fulfill({ json: report, headers: cors });
    });
    await open(page);
    await page.evaluate(() => void (location.hash = '#profile'));
    await page.locator('#profile-page [data-page="profile"]').getByRole('link', { name: 'Usage' }).click();
    const usage = page.locator('#usage');
    await expect(usage).toContainText('Mukoko Free');
    await expect(usage).toContainText('50% used');
    await expect(usage).toContainText('glm-5.3');
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^Bearer eyJ/);
    await page.locator('#profile-page [data-page="profile/usage"]').getByRole('link', { name: 'Apps' }).click();
    await page.goBack();
    await expect(usage).toContainText('50% used');
    expect(keys).toHaveLength(2);
  });

  test('Usage and Devices keep to the one text scale and icon scale (e2e/type-scale.spec.ts holds every other screen to it)', async ({ page }) => {
    const lastActiveAt = new Date().toISOString();
    await steer(page, {
      session: true,
      tokens: [tokenFor('user-A')],
      devices: [
        { id: 'session_1', browser: 'Safari', os: 'iPhone', form: 'phone', current: true, lastActiveAt },
        { id: 'session_2', browser: 'Chrome', os: 'Windows', form: 'desktop', current: false, lastActiveAt },
      ],
    });
    await page.route(`${MOCK}/v1/usage`, (route) =>
      route.request().method() === 'OPTIONS' ? route.fulfill({ status: 204, headers: cors }) : route.fulfill({ json: report, headers: cors }),
    );
    await open(page);
    for (const [at, ready] of [['profile/usage', 'glm-5.3'], ['settings/devices', 'Chrome on Windows']] as const) {
      await page.evaluate((hash) => void (location.hash = hash), at);
      await expect(page.locator(`[data-page="${at}"]`)).toContainText(ready);
      const { '17px': _main, '15px': _note, ...other } = await sizesOnScreen(page);
      expect(other, at).toEqual({});
      const { '16px': _small, '20px': _icon, '24px': _bar, ...odd } = await iconsOnScreen(page);
      expect(odd, `icons, ${at}`).toEqual({});
    }
  });

  test('when it cannot be read the page says so, and Try again reads it', async ({ page }) => {
    await steer(page, { session: true, tokens: [tokenFor('user-A')] });
    let broken = true;
    await page.route(`${MOCK}/v1/usage`, async (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      await (broken ? route.fulfill({ status: 503, json: {}, headers: cors }) : route.fulfill({ json: report, headers: cors }));
    });
    await open(page);
    await page.evaluate(() => void (location.hash = '#profile/usage'));
    await expect(page.locator('#usage')).toContainText('could not be read');
    broken = false;
    await page.locator('#usage').getByRole('button', { name: 'Try again' }).click();
    await expect(page.locator('#usage')).toContainText('50% used');
  });

  test('offline mode makes no request, and says why there is nothing to show', async ({ page }) => {
    await steer(page, { session: true, tokens: [tokenFor('user-A')] });
    let calls = 0;
    await page.route(`${MOCK}/v1/usage`, (route) => ((calls += 1), route.abort()));
    await open(page);
    await openAccount(page, 'offline');
    await page.locator('#offline-mode').click();
    await page.evaluate(() => void (location.hash = '#profile/usage'));
    await expect(page.locator('#usage')).toContainText('You are offline');
    expect(calls).toBe(0);
  });
});

test.describe('did this help (docs/product-signals.md)', () => {
  /** Every count the page sends, in order. */
  async function counts(page: Page) {
    const sent: Record<string, unknown>[] = [];
    await page.route('**/chat/signals', async (route) => {
      sent.push(route.request().postDataJSON() as Record<string, unknown>);
      await route.fulfill({ status: 204 });
    });
    return sent;
  }
  // Several copies of the token: a first visit may renew the session more than once (the service worker taking over the page),
  // and the stand-in's fallback token names nobody.
  const of = (sent: Record<string, unknown>[], ...kinds: string[]) => sent.filter((s) => kinds.includes(String(s.kind)));

  test('a visit and an answer are counted once, and a rating carries no words from the chat', async ({ page }) => {
    const sent = await counts(page);
    await steer(page, { session: true, tokens: Array(5).fill(tokenFor('user_rating')) });
    await open(page);
    await ask(page, 'maize planting question');
    const reply = page.locator('article.msg.bot:not(.pending)').last();
    const down = reply.locator('.rate-down');
    await expect(reply.locator('.rate-reasons')).toBeHidden();
    await down.click();
    await expect(down).toHaveAttribute('aria-pressed', 'true');
    await expect(down.locator('svg')).toBeVisible(); // a tick, so chosen does not look like merely pressed
    await expect(reply.locator('.rate-thanks')).toHaveText('Thanks for telling us.');
    await reply.getByRole('button', { name: 'Hard to understand' }).click();
    await expect.poll(() => of(sent, 'rating', 'reason').length).toBe(2);
    expect(of(sent, 'rating', 'reason').map((s) => [s.kind, s.detail, s.undo])).toEqual([['rating', 'down', false], ['reason', 'unclear', false]]);
    await expect.poll(() => of(sent, 'open', 'answered').map((s) => s.kind)).toEqual(['open', 'answered']);
    expect(JSON.stringify(sent)).not.toMatch(/maize|user_rating/i);

    // A thumb slips on a phone: pressing again takes both back, so the totals come out right.
    await down.click();
    await expect(down).toHaveAttribute('aria-pressed', 'false');
    await expect(down.locator('svg')).toHaveCount(0);
    await expect(reply.locator('.rate-thanks')).toHaveText('');
    await expect(reply.locator('.rate-reasons')).toBeHidden();
    await expect.poll(() => of(sent, 'rating', 'reason').filter((s) => s.undo).length).toBe(2);
  });

  test('a rating is still there after a reload, and the same day is not a second visit', async ({ page }) => {
    const sent = await counts(page);
    await steer(page, { session: true, tokens: Array(5).fill(tokenFor('user_kept')) });
    await open(page);
    await ask(page, 'maize planting question');
    const up = page.locator('article.msg.bot:not(.pending)').last().locator('.rate-up');
    await up.click();
    await expect.poll(() => of(sent, 'open', 'answered', 'rating').length).toBe(3);
    // The count can leave before the device has finished writing the rating down: wait for the write, then reload.
    await expect
      .poll(() =>
        page.evaluate(async () => {
          for (const { name } of await indexedDB.databases()) {
            const db = await new Promise<IDBDatabase>((ok) => {
              const open = indexedDB.open(name!);
              open.onsuccess = () => ok(open.result);
            });
            const threads = await new Promise<unknown[]>((ok) => {
              const all = db.transaction('threads').objectStore('threads').getAll();
              all.onsuccess = () => ok(all.result);
            });
            db.close();
            if (JSON.stringify(threads).includes('"rating":{"vote":"up"}')) return true;
          }
          return false;
        }),
      )
      .toBe(true);
    await page.reload();
    await page.waitForSelector('html[data-auth-ready="true"]');
    await expect(up).toHaveAttribute('aria-pressed', 'true');
    expect(of(sent, 'open')).toHaveLength(1);
  });

  test('the buttons fit a small phone and meet the 45px touch floor', async ({ page }) => {
    await counts(page);
    await open(page);
    await ask(page, 'maize planting question');
    const reply = page.locator('article.msg.bot:not(.pending)').last();
    const up = reply.locator('.rate-up');
    const place = async () => {
      const [b, r] = [(await up.boundingBox())!, (await reply.boundingBox())!];
      return [b.x - r.x, b.y - r.y];
    };
    const before = await place();
    await up.click();
    await expect(reply.locator('.rate-thanks')).toBeVisible();
    // The tapped button stays under the thumb (it may grow for its tick), measured in the answer because the page may scroll.
    expect(await place()).toEqual(before);
    await reply.locator('.rate-down').click();
    for (const b of await reply.locator('.btn.rate').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(45);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
});
