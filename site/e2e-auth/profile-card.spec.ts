import { expect, test, type Page } from '@playwright/test';
import { ask, underTheFloor } from '../e2e/helpers';

// "Complete your profile" (src/chat/profile-card.ts). The session and the answer about the profile are stand-ins of this file's own;
// chat answers come from the other projects' mock gateway, so mukoko.spec.ts can count what reaches this one's.
const token = `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify({ sub: 'person-profile' })).toString('base64url')}.sig`;
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type' };
type Reply = { status?: number; body?: unknown };

test.use({ serviceWorkers: 'block' });

async function open(page: Page, reply: () => Reply, at = '/chat/') {
  const asked: (string | undefined)[] = [];
  await page.route('**/auth/token', (route) => route.fulfill({ json: { access_token: token, expires_at: Math.floor(Date.now() / 1000) + 300 } }));
  await page.route('http://127.0.0.1:8789/**', (route) => route.continue({ url: route.request().url().replace(':8789/', ':8788/') }));
  await page.route('**/v1/profile/missing', (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    asked.push(route.request().headers().authorization);
    const { status = 200, body = {} } = reply();
    return route.fulfill({ status, headers: cors, json: body });
  });
  await page.goto(at);
  await page.waitForSelector('html[data-auth-ready="true"]');
  return asked;
}
const card = (page: Page) => page.getByRole('region', { name: 'Complete your profile' });
const comeBack = (page: Page) => page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')));

test('it names what is missing, on every page, and opens the step with the way back', async ({ page }) => {
  const asked = await open(page, () => ({ body: { missing: ['username', 'family_name', 'birthdate'] } }));
  await expect(card(page)).toContainText('Add your last name, username and date of birth.');
  expect(asked[0]).toBe(`Bearer ${token}`);
  await expect(card(page).getByRole('button')).toHaveCount(0); // nothing closes it
  expect(await underTheFloor(page)).toEqual([]);

  const add = card(page).getByRole('link', { name: 'Add: Complete your profile' });
  await page.evaluate(() => void (location.hash = '#projects'));
  await expect(page.locator('#projects-page')).toBeVisible();
  await expect(card(page)).toBeVisible();
  await add.focus();
  const url = new URL((await add.getAttribute('href'))!);
  expect(url.origin + url.pathname).toBe('https://identity.mukoko.com/welcome');
  expect(url.searchParams.get('return_to')).toBe('http://127.0.0.1:4323/chat/#projects');
});

test('it covers nothing: the chat works beside it, and it makes room for the keyboard', async ({ page }) => {
  await open(page, () => ({ body: { missing: ['username'] } }));
  await expect(card(page)).toBeVisible();
  await ask(page, 'When should I plant maize?');
  await expect(page.locator('#log article').first()).toBeVisible();
  const [note, thread, dock] = await page.evaluate(() => ['#profile-note', '#thread', '.dock'].map((s) => document.querySelector(s)!.getBoundingClientRect().toJSON()));
  expect(note.bottom).toBeLessThanOrEqual(thread.top);
  expect(thread.bottom).toBeLessThanOrEqual(dock.top);
  expect(dock.bottom).toBeLessThanOrEqual(640);
  await page.evaluate(() => document.documentElement.toggleAttribute('data-keyboard', true));
  await expect(card(page)).toBeHidden();
});

test('it lines up with the message box on a computer', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, () => ({ body: { missing: ['username'] } }));
  await expect(card(page)).toBeVisible();
  const [note, box] = await page.evaluate(() => ['#profile-note', '#composer'].map((s) => document.querySelector(s)!.getBoundingClientRect().toJSON()));
  expect(Math.abs(note.left - box.left)).toBeLessThanOrEqual(1);
  expect(Math.abs(note.right - box.right)).toBeLessThanOrEqual(1);
});

test('it goes when nothing is missing any more', async ({ page }) => {
  let missing = ['username'];
  await open(page, () => ({ body: { missing } }));
  await expect(card(page)).toBeVisible();
  missing = [];
  await comeBack(page);
  await expect(card(page)).toBeHidden();
});

for (const [name, reply] of [
  ['an error', { status: 503 }],
  ['no such route', { status: 404, body: { error: 'not_found' } }],
  ['an answer without the list', { body: { ok: true } }],
  ['a finished profile', { body: { missing: [] } }],
] as [string, Reply][])
  test(`it stays away with ${name}`, async ({ page }) => {
    const asked = await open(page, () => reply);
    await expect.poll(() => asked.length).toBeGreaterThan(0);
    await page.waitForTimeout(200);
    await expect(page.locator('#profile-note')).toBeHidden();
    await expect(page.locator('#q')).toBeVisible();
  });
