import { expect, test, type Browser, type Page } from '@playwright/test';
import { ask, backToChat, openChats, openPrivacy, underTheFloor } from '../e2e/helpers';
import { account } from '../test/app/account';

// Chats that follow the account (src/chat/sync.ts), in two browsers signed in as one person. The account is a stand-in with the
// Servers API's rules (test/app/account.ts). The session is a stand-in of this file's own and the answers come from the other
// projects' mock gateway: mukoko.spec.ts counts what reaches the stub and the gateway of this one, at the same time.
const token = `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify({ sub: 'person-saved' })).toString('base64url')}.sig`;
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS' };

async function device(browser: Browser, server: ReturnType<typeof account> | null): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true, serviceWorkers: 'block', baseURL: 'http://127.0.0.1:4323' });
  const page = await context.newPage();
  let signedIn = true;
  await context.route('**/auth/*', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/auth/logout') {
      signedIn = false;
      return route.fulfill({ status: 204 });
    }
    if (path !== '/auth/token') return route.fulfill({ status: 503, json: { error: 'unavailable' } });
    return signedIn
      ? route.fulfill({ json: { access_token: token, expires_at: Math.floor(Date.now() / 1000) + 300 } })
      : route.fulfill({ status: 401, json: { error: 'no_session' } });
  });
  await context.route('http://127.0.0.1:8789/**', (route) => route.continue({ url: route.request().url().replace(':8789/', ':8788/') }));
  await context.route('**/v1/conversations**', async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (!server) return route.fulfill({ status: 404, headers: cors, json: { error: 'not_found' } });
    expect(req.headers().authorization).toBe(`Bearer ${token}`);
    const res = await server.fetch(req.url(), { method: req.method(), ...(req.postData() ? { body: req.postData()! } : {}) });
    return route.fulfill({ status: res.status, headers: { ...cors, 'Content-Type': 'application/json' }, body: await res.text() });
  });
  await page.goto('/chat/');
  await page.waitForSelector('html[data-auth-ready="true"]');
  return page;
}
const chatRow = (page: Page, name: string) => page.locator('#chat-sidebar .chat-row', { hasText: name });
async function turnOn(page: Page) {
  await openPrivacy(page, 'saved-chats');
  await page.locator('#follow').click();
  await expect(page.locator('#follow')).toHaveAttribute('aria-checked', 'true');
}

test('a person turns it on, and their chats are there on their other phone and gone from both when deleted', async ({ browser }) => {
  const server = account();
  const one = await device(browser, server);
  await ask(one, 'Before it was on');
  await expect(one.locator('article.msg.bot .cite').first()).toBeVisible();
  expect(server.log.filter((l) => !l.startsWith('GET')), 'nothing leaves before they say so').toEqual([]);

  await turnOn(one);
  await expect(one.locator('#follow-here p')).toHaveText('1 chat is on this device only.');
  expect(server.chats.size).toBe(0);
  expect(await underTheFloor(one)).toEqual([]);
  await one.locator('#follow-add').click();
  await expect(one.locator('#follow-here')).toBeHidden();
  await expect(one.locator('#follow-state')).toHaveText('Everything is saved.');
  expect(server.chats.size).toBe(1);

  await backToChat(one);
  await ask(one, 'And after');
  await expect(one.locator('article.msg.bot')).toHaveCount(2);
  await expect.poll(() => [...server.chats.values()][0]!.rows.length).toBe(4);

  const two = await device(browser, server);
  await openChats(two);
  await two.locator('#side-search').click(); // what was said on the other phone is found on this one (#485)
  await two.locator('#search-all').fill('and after');
  await expect(two.locator('#found-chats a')).toHaveCount(1);
  await two.locator('#found-chats a').click();
  await expect(two.locator('article.msg')).toHaveCount(4);
  await expect(two.locator('article.msg.bot .cite').first()).toBeVisible();
  await two.reload(); // a chat that came from the account is not asked again
  await two.waitForSelector('html[data-auth-ready="true"]');
  await expect(two.locator('article.msg')).toHaveCount(4);
  await expect(two.locator('article.msg.queued')).toHaveCount(0);

  two.on('dialog', (d) => {
    expect(d.message()).toContain('all your devices');
    void d.accept();
  });
  await two.locator('#chat-menu').click();
  await two.locator('#delete-chat').click();
  await expect.poll(() => server.chats.size).toBe(0);
  await one.reload();
  await one.waitForSelector('html[data-auth-ready="true"]');
  await openChats(one);
  await expect(chatRow(one, 'Before it was on')).toHaveCount(0);
  await one.context().close();
  await two.context().close();
});

test('while it is not on offer nothing about it shows, and the pages say chats are on this device only', async ({ browser }) => {
  const page = await device(browser, null);
  await openPrivacy(page);
  await page.waitForTimeout(2000);
  await expect(page.locator('#follow-row')).toBeHidden();
  await expect(page.locator('[data-page="settings/privacy"]')).toContainText('saved on this device only');
  await page.context().close();
});

test('Delete history empties the account, signing out with delete does not, and turning it off says what is left', async ({ browser }) => {
  const server = account();
  const page = await device(browser, server);
  await turnOn(page);
  await backToChat(page);
  await ask(page, 'Keep this one');
  await expect.poll(() => server.chats.size).toBe(1);

  await openPrivacy(page);
  await expect(page.locator('[data-page="settings/privacy"]')).toContainText('in your Mukoko account');
  await page.locator('#follow-row a').click();
  await page.locator('#follow').click();
  await expect(page.locator('#follow-left')).toBeVisible();
  expect(server.chats.size).toBe(1);
  await page.locator('#follow').click();

  await openPrivacy(page, 'delete-history');
  await expect(page.locator('#delete-both')).toBeVisible();
  await page.locator('#delete-history').click();
  await expect.poll(() => server.chats.size).toBe(0);

  await ask(page, 'Another');
  await expect.poll(() => server.chats.size).toBe(1);
  await page.evaluate(() => (location.hash = 'settings/sign-out'));
  await page.locator('#signout-delete').check();
  await page.locator('#signout-confirm').click();
  await expect(page.locator('#auth')).toBeVisible();
  expect(server.chats.size, 'signing out leaves the account alone').toBe(1);
  await page.context().close();
});
