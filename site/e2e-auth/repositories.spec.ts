import AxeBuilder from '@axe-core/playwright';
import { devices, expect, test, type Page } from '@playwright/test';
import { ask, makeProject, openAccount } from '../e2e/helpers';

// A project's GitHub repositories: chosen on its page, sent with the questions asked in its chats, and nowhere else
// (src/chat/repositories-ui.ts). The gateway's side is gateway/src/repositories.ts; here it is a stand-in.
const STUB = 'http://127.0.0.1:4323/__stub/auth';
const cors = { 'Access-Control-Allow-Origin': '*' };
const farm = {
  json: {
    repositories: [
      { id: 11, full_name: 'farm/maize', description: 'Planting <b>dates</b>', private: false },
      { id: 12, full_name: 'farm/wells', private: false },
      { id: 13, full_name: 'farm/roads', private: false },
      { id: 14, full_name: 'farm/tools', private: false },
    ],
    more: false,
  },
};

/** Every body the app sends to answer a question. */
async function start(page: Page, payload = 'valid-secret-payload') {
  await page.request.post(STUB, { data: { session: true, tokens: [`eyJhbGciOiJSUzI1NiJ9.${payload}.sig`] } });
  await page.route('**/v1/projects/repositories', () => { throw new Error('Repository selection must not use manual public lookup'); });
  const sent: { repositories?: unknown }[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/v1/chat/completions')) sent.push(r.postDataJSON() as { repositories?: unknown });
  });
  await page.goto('/chat/');
  await page.waitForSelector('html[data-auth-ready="true"]');
  return sent;
}
const group = (page: Page) => page.locator('#project-repositories');
async function add(page: Page, ...names: string[]) {
  await box(page).getByRole('button', { name: 'Choose repositories from GitHub' }).click();
  const picker = page.locator('#github-repository');
  for (const name of names) await picker.getByRole('button', { name }).click();
  await box(page).getByRole('button', { name: 'Add selected repositories' }).click();
}

test('a repository is chosen for a project and goes with the questions asked in it, and only those', async ({ page }) => {
  await account(page, { status: linked, repositories: farm });
  const sent = await start(page);
  await makeProject(page, 'Harvest');
  await expect(page.locator('#repository-name')).toHaveCount(0);
  await add(page, 'farm/maize');
  await expect(group(page)).toContainText('farm/maize');
  await expect(group(page), 'the owner\'s words are text, never markup').toContainText('Planting <b>dates</b>');
  const { violations } = await new AxeBuilder({ page }).include('#projects-page').analyze();
  expect(violations).toEqual([]);

  await page.getByRole('button', { name: 'New chat in this project' }).click();
  await ask(page, 'Is everyone equal under the law?');
  await expect(page.locator('.cite').first()).toBeVisible();
  expect(sent.at(-1)!.repositories).toEqual([{ repository: 'farm/maize', repository_id: 11, account: true }]);

  await page.locator('#new-chat').evaluate((b: HTMLElement) => b.click());
  await ask(page, 'Is everyone equal under the law?');
  await expect(page.locator('.cite').first()).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(sent.at(-1)).not.toHaveProperty('repositories');
});

test('up to three, kept after a reload, and removed one by one', async ({ page }) => {
  await account(page, { status: linked, repositories: farm });
  await start(page);
  await makeProject(page, 'Harvest');
  await box(page).getByRole('button', { name: 'Choose repositories from GitHub' }).click();
  const picker = page.locator('#github-repository');
  await expect(picker.getByRole('button', { name: 'farm/maize' })).toBeFocused();
  await page.keyboard.press('Space'); // select without typing or a mouse
  await picker.getByRole('button', { name: 'farm/wells' }).click();
  await picker.getByRole('button', { name: 'farm/roads' }).click();
  await expect(picker.getByRole('button', { pressed: true })).toHaveCount(3);
  await expect(picker.getByRole('button', { name: 'farm/tools' })).toBeDisabled();
  await expect(box(page).getByRole('status')).toHaveText('3 of 3 selected');
  await box(page).getByRole('button', { name: 'Add selected repositories' }).click();
  await expect(group(page).getByRole('button')).toHaveCount(3);
  await expect(box(page)).toContainText('This project has three repositories.');
  await expect(box(page).getByRole('button', { name: 'Choose repositories from GitHub' })).toHaveCount(0);

  await page.reload();
  await expect(group(page).getByRole('button')).toHaveCount(3);
  await page.locator('#project-edit').click();
  await page.locator('#project-name').fill('Harvest 2027');
  await page.locator('#project-form [type="submit"]').click();
  await expect(group(page).getByRole('button'), 'editing the project keeps them').toHaveCount(3);
  const remove = group(page).getByRole('button', { name: 'Remove farm/wells' });
  await expect(remove.locator('svg')).toHaveCount(1);
  await expect(remove).toHaveText('');
  await remove.click();
  await expect(group(page)).not.toContainText('farm/wells');
  await expect(group(page).getByRole('button', { name: 'Remove farm/roads' })).toBeFocused();
  await expect(box(page).getByRole('button', { name: 'Choose repositories from GitHub' })).toBeVisible();
});

test('an answer written without a repository says so', async ({ page }) => {
  await account(page, { status: linked, repositories: farm });
  await start(page);
  await page.route('**/v1/chat/completions', (route) =>
    route.fulfill({
      headers: cors,
      json: {
        id: 'x',
        choices: [{ message: { role: 'assistant', content: 'Plant in November.' }, finish_reason: 'stop' }],
        shamwari: { scope: 'platform', grounded: false, citations: [], repositories: { unread: [{ repository: 'farm/maize', why: 'unavailable' }] } },
      },
    }),
  );
  await makeProject(page, 'Harvest');
  await add(page, 'farm/maize');
  await expect(group(page)).toContainText('farm/maize');
  await page.getByRole('button', { name: 'New chat in this project' }).click();
  await ask(page, 'When do I plant?');
  await expect(page.locator('.msg.bot')).toContainText('Answered without reading farm/maize.');
});

// A person's own GitHub account (src/chat/github-account-ui.ts). GitHub and the gateway are both stand-ins here.
const AUTHORIZE = 'https://github.com/login/oauth/authorize?client_id=x&state=s1';
async function account(page: Page, replies: Record<string, { status?: number; json: unknown }>) {
  const calls: { action: string; body: unknown }[] = [];
  await page.route('**/v1/projects/github/*', (route) => {
    const action = new URL(route.request().url()).pathname.split('/').pop()!;
    calls.push({ action, body: route.request().postDataJSON() });
    const { status = 200, json } = replies[action] ?? { status: 503, json: { error: 'module_unavailable' } };
    return route.fulfill({ status, headers: cors, json });
  });
  return calls;
}
const box = (page: Page) => page.locator('#github-account');
const linked = { json: { available: true, linked: true, login: 'tariro' } };
const mine = {
  json: {
    repositories: [{ id: 21, full_name: 'tariro/books', private: true }, { id: 22, full_name: 'tariro/open', private: false }],
    more: false,
    choose_url: 'https://github.com/apps/shamwari-ai/installations/new',
  },
};

test('linking unavailable shows an honest state rather than manual entry', async ({ page }) => {
  const calls = await account(page, { status: { json: { available: false, linked: false } } });
  await start(page);
  await makeProject(page, 'Harvest');
  await expect.poll(() => calls.length).toBe(1);
  await expect(box(page)).toContainText('GitHub account linking is not available just now.');
  await expect(box(page).getByRole('button', { name: 'Check connection again' })).toBeVisible();
  await expect(page.locator('#repository-name')).toHaveCount(0);
  await expect(box(page).getByRole('button', { name: 'Choose repositories from GitHub' })).toHaveCount(0);
  expect(calls.filter(c => c.action === 'repositories')).toHaveLength(0);
});

test('linking goes to GitHub and comes back to the same project, with the code out of the address', async ({ page }) => {
  const calls = await account(page, {
    status: { json: { available: true, linked: false } },
    start: { json: { url: AUTHORIZE } },
    finish: { json: { linked: true, login: 'tariro' } },
  });
  await page.route('https://github.com/**', (route) => route.fulfill({ status: 302, headers: { Location: 'http://127.0.0.1:4323/chat/github/?code=c0de&state=s1' } }));
  await start(page);
  await makeProject(page, 'Harvest');
  const address = page.url();
  await box(page).getByRole('button', { name: 'Link GitHub' }).click();
  await expect(page.locator('#repository-note')).toHaveText('GitHub is linked as tariro. If that is not you, unlink it.');
  expect(page.url()).toBe(address);
  await expect(page.getByRole('main').getByRole('heading', { name: 'Harvest', exact: true })).toBeVisible();
  expect(calls.filter((c) => c.action === 'finish')).toEqual([{ action: 'finish', body: { code: 'c0de', state: 's1' } }]);
  await page.reload();
  await expect(box(page)).toBeVisible();
  expect(calls.filter((c) => c.action === 'finish'), 'once').toHaveLength(1);
});

test('saying no on GitHub links nothing, and a page that is not GitHub is never opened', async ({ page }) => {
  const calls = await account(page, { status: { json: { available: true, linked: false } }, start: { json: { url: 'https://evil.example/login' } } });
  await start(page);
  await makeProject(page, 'Harvest');
  const address = page.url();
  await box(page).getByRole('button', { name: 'Link GitHub' }).click();
  await expect(page.locator('#repository-note')).toHaveText('GitHub could not be read just now. Try again soon.');
  expect(page.url()).toBe(address);
  await page.goto('/chat/github/?error=access_denied');
  await expect(page).toHaveURL(/\/chat\/#projects$/);
  expect(calls.filter((c) => c.action === 'finish')).toEqual([]);
});

test('what happens to a private repository is said before one can be chosen, and it goes marked with the question', async ({ page }) => {
  await account(page, { status: linked, repositories: mine });
  const sent = await start(page);
  await makeProject(page, 'Harvest');
  await expect(box(page)).toContainText('Linked to GitHub as tariro.');
  await expect(box(page)).toContainText("may go to Shamwari's Cloud AI on other companies' computers to answer questions. It is never used for training.");
  await box(page).getByRole('button', { name: 'Choose repositories from GitHub' }).click();
  const picker = page.locator('#github-repository');
  await expect(picker.getByRole('button')).toHaveCount(2);
  await picker.getByRole('button', { name: 'tariro/books' }).click();
  await picker.getByRole('button', { name: 'tariro/open' }).click();
  await expect(picker.getByRole('button', { pressed: true })).toHaveCount(2);
  await expect(box(page).getByRole('link')).toHaveAttribute('rel', 'noopener noreferrer');
  const { violations } = await new AxeBuilder({ page }).include('#projects-page').analyze();
  expect(violations).toEqual([]);
  await box(page).getByRole('button', { name: 'Add selected repositories' }).click();
  await expect(group(page)).toContainText('tariro/books');
  await expect(group(page)).toContainText('Private. Read with your GitHub account.');
  await expect(group(page)).toContainText('tariro/open');
  await page.getByRole('button', { name: 'New chat in this project' }).click();
  await ask(page, 'Is everyone equal under the law?');
  await expect(page.locator('.cite').first()).toBeVisible();
  expect(sent.at(-1)!.repositories).toEqual([
    { repository: 'tariro/books', repository_id: 21, private: true, account: true },
    { repository: 'tariro/open', repository_id: 22, account: true },
  ]);
});

test('after changing what Shamwari may see, the list is asked for again, and coming back from that says nothing', async ({ page, context }) => {
  const calls = await account(page, { status: linked, repositories: { json: { repositories: [], more: false, choose_url: mine.json.choose_url } } });
  await context.route('https://github.com/**', (route) => route.fulfill({ body: 'GitHub' }));
  await start(page);
  await makeProject(page, 'Harvest');
  const choose = box(page).getByRole('button', { name: 'Choose repositories from GitHub' });
  await choose.click();
  await expect(box(page)).toContainText('There are no more repositories to add from this GitHub connection.');
  await box(page).getByRole('link', { name: 'Choose what Shamwari may see on GitHub' }).click();
  await choose.click();
  await expect.poll(() => calls.filter((c) => c.action === 'repositories').length).toBe(2);
  await page.goto('/chat/github/?installation_id=5&setup_action=install');
  await expect(page).toHaveURL(/\/chat\/#projects$/);
  await expect(page.locator('#repository-note')).toHaveText('');
});

test('signing out leaves no name of the account or of a private repository in the page', async ({ page }) => {
  await account(page, { status: linked, repositories: mine });
  // Somebody the app can tell apart, so that what they keep is their own.
  await start(page, Buffer.from(JSON.stringify({ sub: 'user_tariro' })).toString('base64url'));
  await makeProject(page, 'Harvest');
  await box(page).getByRole('button', { name: 'Choose repositories from GitHub' }).click();
  await box(page).getByRole('button', { name: 'tariro/books' }).click();
  await box(page).getByRole('button', { name: 'Add selected repositories' }).click();
  await expect(group(page)).toContainText('tariro/books');
  await openAccount(page, 'sign-out');
  await page.locator('#signout-confirm').click();
  await expect(page.locator('#auth')).toBeVisible();
  await expect(box(page)).toBeEmpty();
  await expect(page.locator('#github-repository')).toHaveCount(0);
  await expect(group(page)).toBeEmpty();
});

test('unlinking says so, and shows where to finish it when GitHub did not confirm', async ({ page }) => {
  await account(page, { status: linked, remove: { json: { linked: false, revoked: false, settings_url: 'https://github.com/settings/apps/authorizations' } } });
  await start(page);
  await makeProject(page, 'Harvest');
  await box(page).getByRole('button', { name: 'Unlink GitHub' }).click();
  await expect(page.locator('#repository-note')).toHaveText('GitHub is unlinked. Private repositories are no longer read.');
  await expect(box(page).getByRole('link', { name: 'Remove Shamwari on GitHub too' })).toHaveAttribute('href', 'https://github.com/settings/apps/authorizations');
  await expect(box(page).getByRole('button', { name: 'Link GitHub' })).toBeFocused();
});

test('a link that GitHub has ended is offered again', async ({ page }) => {
  await account(page, { status: linked, repositories: { status: 409, json: { error: 'not_linked' } } });
  await start(page);
  await makeProject(page, 'Harvest');
  await box(page).getByRole('button', { name: 'Choose repositories from GitHub' }).click();
  await expect(page.locator('#repository-note')).toHaveText('Link your GitHub account again.');
  await expect(box(page).getByRole('button', { name: 'Link GitHub' })).toBeVisible();
});

const marketplaceAccount = (page: Page) => page.locator('#github-marketplace-account');

test('GitHub is included in Plugins by default but only connects when linking is available', async ({ page }) => {
  const calls = await account(page, { status: { json: { available: false, linked: false } } });
  await start(page);
  await page.goto('/chat/#plugins/plugins');
  await expect(page.locator('#plugins-page')).toContainText('Internal review tools are not included.');
  await expect(marketplaceAccount(page)).toContainText('GitHub account linking is not available just now.');
  await expect(marketplaceAccount(page).getByRole('button', { name: 'Link GitHub' })).toHaveCount(0);
  await expect.poll(() => calls.map((c) => c.action)).toEqual(['status']);
});

test('link GitHub from the marketplace and return there without selecting a repository', async ({ page }) => {
  const calls = await account(page, {
    status: { json: { available: true, linked: false } },
    start: { json: { url: AUTHORIZE } },
    finish: { json: { linked: true, login: 'tariro' } },
    repositories: mine,
  });
  await page.route('https://github.com/**', (route) => route.fulfill({
    status: 302, headers: { Location: 'http://127.0.0.1:4323/chat/github/?code=c0de&state=s1' },
  }));
  await start(page);
  await page.goto('/chat/#plugins/plugins');
  await marketplaceAccount(page).getByRole('button', { name: 'Link GitHub' }).click();
  await expect(page).toHaveURL(/#plugins\/plugins$/);
  await expect(marketplaceAccount(page)).toContainText('Linked to GitHub as tariro.');
  await expect(page.locator('#github-marketplace-note')).toContainText('GitHub is linked as tariro.');
  expect(calls.filter((c) => c.action === 'finish')).toEqual([{ action: 'finish', body: { code: 'c0de', state: 's1' } }]);
  expect(calls.filter((c) => c.action === 'repositories')).toHaveLength(0);
  await expect(marketplaceAccount(page).getByRole('button', { name: 'Choose repositories from GitHub' })).toHaveCount(0);
  expect((await new AxeBuilder({ page }).include('#plugins-page').analyze()).violations).toEqual([]);
  await makeProject(page, 'Harvest');
  await expect(box(page)).toContainText('Linked to GitHub as tariro.');
  await expect(marketplaceAccount(page)).toBeEmpty();
  await box(page).getByRole('button', { name: 'Choose repositories from GitHub' }).click();
  await expect(box(page)).toContainText('tariro/books');
  expect(calls.filter((c) => c.action === 'repositories')).toHaveLength(1);
});

test('unlink from the marketplace without fetching any repository, and sign-out clears identity', async ({ page }) => {
  const calls = await account(page, { status: linked, remove: { json: { linked: false, revoked: true } } });
  await start(page, Buffer.from(JSON.stringify({ sub: 'user_tariro' })).toString('base64url'));
  await page.goto('/chat/#plugins/plugins');
  await expect(marketplaceAccount(page)).toContainText('Linked to GitHub as tariro.');
  await marketplaceAccount(page).getByRole('button', { name: 'Unlink GitHub' }).click();
  await expect(marketplaceAccount(page).getByRole('button', { name: 'Link GitHub' })).toBeFocused();
  await expect(page.locator('#github-marketplace-note')).toContainText('GitHub is unlinked.');
  expect(calls.filter((c) => c.action === 'repositories')).toHaveLength(0);
  await openAccount(page, 'sign-out');
  await page.locator('#signout-confirm').click();
  await expect(page.locator('#auth')).toBeVisible();
  await expect(marketplaceAccount(page)).toBeEmpty();
  await expect(page.locator('#github-marketplace-note')).toBeEmpty();
});

test('an unlink completing after leaving the marketplace also clears the project connection', async ({ page }) => {
  let finish!: () => void;
  const hold = new Promise<void>((resolve) => { finish = resolve; });
  await account(page, { status: linked });
  await page.route('**/v1/projects/github/remove', async (route) => {
    await hold;
    await route.fulfill({ status: 200, headers: cors, json: { linked: false, revoked: true } });
  });
  await start(page);
  await page.goto('/chat/#plugins/plugins');
  await expect(marketplaceAccount(page)).toContainText('Linked to GitHub as tariro.');
  const pending = page.waitForRequest('**/v1/projects/github/remove');
  await marketplaceAccount(page).getByRole('button', { name: 'Unlink GitHub' }).click();
  await pending;
  await makeProject(page, 'Harvest');
  finish();
  await expect(box(page).getByRole('button', { name: 'Link GitHub' })).toBeVisible();
  await expect(box(page)).not.toContainText('Linked to GitHub as tariro.');
});

test('optional filtering cannot admit an ungranted repository or lose earlier selections', async ({ page }) => {
  await account(page, { status: linked, repositories: { json: {
    repositories: [...farm.json.repositories, { id: 999, full_name: 'bad <b>name</b>', private: false }, { id: 998, full_name: 'internal/unknown' }],
    more: false,
  } } });
  await start(page);
  await makeProject(page, 'Harvest');
  await box(page).getByRole('button', { name: 'Choose repositories from GitHub' }).click();
  const picker = page.locator('#github-repository');
  await expect(picker.getByRole('button')).toHaveCount(4);
  await picker.getByRole('button', { name: 'farm/maize' }).click();
  const search = box(page).getByRole('searchbox');
  await search.fill('farm/wells');
  await picker.getByRole('button', { name: 'farm/wells' }).click();
  await search.fill('internal/not-granted');
  await expect(box(page)).toContainText('No repositories match this filter.');
  await expect(picker.getByRole('button')).toHaveCount(0);
  await expect(box(page).getByRole('status')).toHaveText('2 of 3 selected');
  await box(page).getByRole('button', { name: 'Add selected repositories' }).click();
  await expect(group(page)).toContainText('farm/maize');
  await expect(group(page)).toContainText('farm/wells');
  await expect(group(page)).not.toContainText('internal/');
  await makeProject(page, 'Different project');
  await expect(group(page)).toBeEmpty();
});

test.describe('desktop repository picker', () => {
  test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1, userAgent: devices['Desktop Chrome'].userAgent });
  test('signed-in desktop can select repositories and use icon-only removal', async ({ page }) => {
    await account(page, { status: linked, repositories: mine });
    await start(page);
    await page.locator('.side-primary').getByRole('button', { name: 'Projects', exact: true }).click();
    await page.getByRole('link', { name: 'New project' }).click();
    await page.locator('#project-name').fill('Harvest');
    await page.getByRole('button', { name: 'Create project' }).click();
    await expect(page.getByRole('main').getByRole('heading', { name: 'Harvest', exact: true })).toBeVisible();
    await add(page, 'tariro/books', 'tariro/open');
    const remove = group(page).getByRole('button', { name: 'Remove tariro/books' });
    await expect(remove.locator('svg')).toHaveCount(1);
    await expect(remove).toHaveText('');
    await expect((await new AxeBuilder({ page }).include('#projects-page').analyze()).violations).toEqual([]);
    await remove.focus();
    await page.keyboard.press('Enter');
    await expect(group(page)).not.toContainText('tariro/books');
    await expect(group(page).getByRole('button', { name: 'Remove tariro/open' })).toBeFocused();
  });
});
