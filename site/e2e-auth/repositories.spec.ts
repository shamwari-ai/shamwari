import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ask, makeProject } from '../e2e/helpers';

// A project's GitHub repositories: chosen on its page, sent with the questions asked in its chats, and nowhere else
// (src/chat/repositories-ui.ts). The gateway's side is gateway/src/repositories.ts; here it is a stand-in.
const STUB = 'http://127.0.0.1:4323/__stub/auth';
const cors = { 'Access-Control-Allow-Origin': '*' };
const known: Record<string, { id: number; full_name: string; description: string | null }> = {
  'farm/maize': { id: 11, full_name: 'farm/maize', description: 'Planting <b>dates</b>' },
  'https://github.com/farm/wells': { id: 12, full_name: 'farm/wells', description: null },
  'farm/roads': { id: 13, full_name: 'farm/roads', description: null },
};

/** Every body the app sends to answer a question. */
async function start(page: Page) {
  await page.request.post(STUB, { data: { session: true, tokens: ['eyJhbGciOiJSUzI1NiJ9.valid-secret-payload.sig'] } });
  await page.route('**/v1/projects/repositories', (route) => {
    const found = known[(route.request().postDataJSON() as { repository: string }).repository];
    return route.fulfill({ status: found ? 200 : 404, headers: cors, json: found ? { repository: found } : { error: 'repository_not_found' } });
  });
  const sent: { repositories?: unknown }[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/v1/chat/completions')) sent.push(r.postDataJSON() as { repositories?: unknown });
  });
  await page.goto('/chat/');
  await page.waitForSelector('html[data-auth-ready="true"]');
  return sent;
}
const group = (page: Page) => page.locator('#project-repositories');
async function add(page: Page, name: string) {
  await page.locator('#repository-name').fill(name);
  await page.getByRole('button', { name: 'Add repository' }).click();
}

test('a repository is chosen for a project and goes with the questions asked in it, and only those', async ({ page }) => {
  const sent = await start(page);
  await makeProject(page, 'Harvest');
  await add(page, 'nobody/nothing');
  await expect(page.locator('#repository-note')).toHaveText('No public repository has that name.');
  await expect(page.locator('#repository-name'), 'what was typed stays').toHaveValue('nobody/nothing');
  await add(page, 'farm/maize');
  await expect(group(page)).toContainText('farm/maize');
  await expect(group(page), 'the owner\'s words are text, never markup').toContainText('Planting <b>dates</b>');
  await expect(page.locator('#repository-name')).toHaveValue('');
  const { violations } = await new AxeBuilder({ page }).include('#projects-page').analyze();
  expect(violations).toEqual([]);

  await page.getByRole('button', { name: 'New chat in this project' }).click();
  await ask(page, 'Is everyone equal under the law?');
  await expect(page.locator('.cite').first()).toBeVisible();
  expect(sent.at(-1)!.repositories).toEqual([{ repository: 'farm/maize', repository_id: 11 }]);

  await page.locator('#new-chat').evaluate((b: HTMLElement) => b.click());
  await ask(page, 'Is everyone equal under the law?');
  await expect(page.locator('.cite').first()).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(sent.at(-1)).not.toHaveProperty('repositories');
});

test('up to three, kept after a reload, and removed one by one', async ({ page }) => {
  await start(page);
  await makeProject(page, 'Harvest');
  for (const [name, shown] of [['farm/maize', 'farm/maize'], ['https://github.com/farm/wells', 'farm/wells'], ['farm/roads', 'farm/roads']] as const) {
    await add(page, name);
    await expect(group(page)).toContainText(shown);
  }
  await expect(page.locator('#repository-form')).toBeHidden();
  await expect(group(page).getByRole('button', { name: 'Remove farm/roads' }), 'the focus is not lost with the field').toBeFocused();
  await page.reload();
  await expect(group(page).getByRole('button')).toHaveCount(3);
  await page.locator('#project-edit').click();
  await page.locator('#project-name').fill('Harvest 2027');
  await page.locator('#project-form [type="submit"]').click();
  await expect(group(page).getByRole('button'), 'editing the project keeps them').toHaveCount(3);
  await group(page).getByRole('button', { name: 'Remove farm/wells' }).click();
  await expect(group(page)).not.toContainText('farm/wells');
  await expect(page.locator('#repository-name')).toBeFocused();
});

test('an answer written without a repository says so', async ({ page }) => {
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
