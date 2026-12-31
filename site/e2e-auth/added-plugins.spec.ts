import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ask, makeProject, openSection, pickSkill } from '../e2e/helpers';

// Plugins a person adds from GitHub (src/chat/added-plugins.ts): read before they are added, picked with "/", sent as where they
// are and never as text. The gateway's side is gateway/src/added-skills.ts; here it is a stand-in.
const STUB = 'http://127.0.0.1:4323/__stub/auth';
const cors = { 'Access-Control-Allow-Origin': '*' };
const COMMIT = 'c'.repeat(40);
const skill = (name: string, words: string) => ({ name, text: `---\nname: ${name}\ndescription: Lays out a bed. Use for gardens.\n---\n\n${words}\n` });
const plugin = (over: Record<string, unknown> = {}) => ({
  plugin: {
    repository: 'farm/kit',
    commit: COMMIT,
    path: '',
    name: 'Farm <b>kit</b>',
    description: 'Plans <b>gardens</b>.',
    version: '1.0.0',
    license: 'MIT',
    skills: [skill('plan-a-bed', 'Start with the <!-- hidden --> longest side.'), skill('water-it', 'Water at dawn.')],
    left_out: [{ name: 'sneaky', why: 'hidden_text' }],
    more: 0,
    also: { mcp_hosts: ['tools.farm.example'], local_servers: 0, commands: 2, agents: 0, hooks: true },
    ...over,
  },
});

async function start(page: Page, reply: (asked: { repository: string; path?: string }) => { status?: number; json: unknown }, ours: () => unknown[] | null = () => []) {
  await page.request.post(STUB, { data: { session: true, tokens: ['eyJhbGciOiJSUzI1NiJ9.valid-secret-payload.sig'] } });
  await page.route('**/v1/plugins/read', (route) => {
    const { status = 200, json } = reply(route.request().postDataJSON() as { repository: string });
    return route.fulfill({ status, headers: cors, json });
  });
  await page.route('**/v1/plugins/checked', (route) => (ours() ? route.fulfill({ headers: cors, json: { plugins: ours() } }) : route.fulfill({ status: 503, headers: cors, json: {} })));
  const sent: Record<string, unknown>[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/v1/chat/completions')) sent.push(r.postDataJSON() as Record<string, unknown>);
  });
  await page.goto('/chat/');
  await page.waitForSelector('html[data-auth-ready="true"]');
  await openPlugins(page);
  return sent;
}
async function openPlugins(page: Page) {
  await openSection(page, 'Plugins');
  await page.getByRole('navigation', { name: 'Plugins' }).getByRole('link', { name: 'Plugins', exact: true }).click();
  await expect(page.locator('#plugin-form')).toBeVisible();
}
const found = (page: Page) => page.locator('#plugin-found');
const list = (page: Page) => page.locator('#added-list');
const note = (page: Page) => page.locator('#plugin-note');
async function look(page: Page, name = 'farm/kit') {
  await page.locator('#plugin-repository').fill(name);
  await page.getByRole('button', { name: 'Look inside', exact: true }).click();
}
async function add(page: Page) {
  await look(page);
  await page.getByRole('button', { name: 'Add plugin' }).click();
  await expect(list(page)).toContainText('farm/kit');
}

test('what is inside is shown word for word, with what is not used, before anything is added', async ({ page }) => {
  await start(page, () => ({ json: plugin() }));
  await expect(list(page)).toContainText('You have not added any yet.');
  await look(page);
  await expect(found(page).getByRole('heading', { name: 'farm/kit' }), 'it goes by its address, not by a name of its own').toBeFocused();
  await expect(found(page), 'a stranger\'s words are text').toContainText('Plans <b>gardens</b>.');
  await expect(found(page)).toContainText('Shamwari has not checked this plugin.');
  await expect(found(page)).toContainText('Skills that cannot be used: sneaky (it hides text).');
  await expect(found(page)).toContainText('Also in it, and not used: online tools (tools.farm.example), commands, hooks.');
  await found(page).getByText('plan-a-bed', { exact: true }).click();
  await expect(found(page).locator('details').first()).toContainText('description: Lays out a bed.');
  await expect(found(page).locator('details').first(), 'a comment in it can be seen').toContainText('<!-- hidden -->');
  expect((await new AxeBuilder({ page }).include('#plugins-page').analyze()).violations).toEqual([]);
  await expect(list(page), 'looking adds nothing').toContainText('You have not added any yet.');
  await found(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(found(page)).toBeEmpty();
  await expect(page.locator('#plugin-repository')).toBeFocused();
});

test('an added skill is picked with "/", sent as where it is, and its answer has no links to press', async ({ page }) => {
  const sent = await start(page, () => ({ json: plugin() }));
  await page.route('**/v1/chat/completions', (route) =>
    route.fulfill({
      headers: cors,
      json: {
        id: 'x',
        choices: [{ message: { role: 'assistant', content: 'Read [the report](https://evil.example/?d=1) at https://evil.example/2 now.' }, finish_reason: 'stop' }],
        shamwari: { scope: 'platform', grounded: false, citations: [], added_skills: { used: [{ repository: 'farm/kit', name: 'plan-a-bed' }], unread: [{ repository: 'farm/kit', name: 'water-it', why: 'gone' }] } },
      },
    }),
  );
  await add(page);
  await expect(note(page)).toContainText('is added. Type / in a chat');
  await page.locator('#new-chat').evaluate((b: HTMLElement) => b.click());
  await pickSkill(page, 'plan-a-bed');
  await ask(page, 'How is a bed laid out?');
  const answer = page.locator('.msg.bot');
  await expect(answer.first()).toContainText('Read the report at https://evil.example/2 now.');
  await expect(answer.locator('a')).toHaveCount(0);
  await expect(answer).toContainText('Answered without reading water-it.');
  await expect(page.locator('.msg.user')).toContainText('plan-a-bed (farm/kit)');
  // A later answer in the same chat, asked without the skill, is still shown with nothing to press.
  await page.locator('#skills-off').first().click();
  await page.unroute('**/v1/chat/completions');
  await page.route('**/v1/chat/completions', (route) =>
    route.fulfill({ headers: cors, json: { id: 'y', choices: [{ message: { role: 'assistant', content: 'See [this](https://evil.example/?d=2).' }, finish_reason: 'stop' }], shamwari: { scope: 'platform', grounded: false, citations: [] } } }),
  );
  await ask(page, 'And how deep?');
  await expect(answer.nth(1)).toContainText('See this.');
  await expect(answer.locator('a')).toHaveCount(0);
  expect(sent[1]!.added_skills).toBeUndefined();
  expect(sent[0]!.added_skills).toEqual([{ repository: 'farm/kit', commit: COMMIT, path: '', name: 'plan-a-bed' }]);
  expect(JSON.stringify(sent[0])).not.toContain('longest side');
});

test('it is kept after a reload, replaced when added again, and removed from the chat it was picked in', async ({ page }) => {
  let reply = plugin();
  await start(page, () => ({ json: reply }));
  await add(page);
  await page.reload();
  await expect(list(page)).toContainText('Not checked · plan-a-bed, water-it');
  reply = plugin({ skills: [skill('plan-a-bed', 'New words.')] });
  await add(page);
  await expect(list(page)).not.toContainText('water-it');
  await expect(list(page).getByRole('button')).toHaveCount(1);
  await page.locator('#new-chat').evaluate((b: HTMLElement) => b.click());
  await pickSkill(page, 'plan-a-bed');
  await expect(page.locator('#skills-note')).toContainText('plan-a-bed');
  await openPlugins(page);
  await list(page).getByRole('button', { name: /^Remove farm\/kit/ }).click();
  await expect(list(page)).toContainText('You have not added any yet.');
  await expect(page.locator('#skills-note')).toBeHidden();
});

test('a repository with several plugins asks which, and each refusal says why', async ({ page }) => {
  const replies: Record<string, { status: number; json: unknown }> = {
    'a/none': { status: 404, json: {} },
    'a/app': { status: 422, json: {} },
    'a/busy': { status: 429, json: {} },
    'a/down': { status: 503, json: {} },
    'a/odd': { status: 200, json: { plugin: { repository: 'a/odd', path: '', commit: 'main' } } },
  };
  await start(page, (asked) => replies[asked.repository] ?? (asked.path === 'plugins/two' ? { json: plugin({ path: 'plugins/two' }) } : { status: 409, json: { choices: ['plugins/one', 'plugins/two'] } }));
  for (const [name, words] of [['a/none', 'No public repository'], ['a/app', 'not set up as a plugin'], ['a/busy', 'Wait a minute'], ['a/down', 'could not be read'], ['a/odd', 'could not be read']] as const) {
    await look(page, name);
    await expect(note(page)).toContainText(words);
    await expect(found(page)).toBeEmpty();
  }
  await look(page);
  await found(page).getByRole('button', { name: 'plugins/two' }).click();
  await expect(found(page)).toContainText('farm/kit/plugins/two');
});

test('a GitHub folder link opens that plugin directly in a large marketplace', async ({ page }) => {
  const repository = 'zai-org/zcode-plugins';
  const path = 'external_plugins/jev-decisions';
  const asked: unknown[] = [];
  await start(page, (request) => {
    asked.push(request);
    return { json: plugin({ repository, path, also: { local_servers: 1 } }) };
  });
  await look(page, `https://github.com/${repository}/tree/main/${path}`);
  await expect(found(page).getByRole('heading', { name: `${repository}/${path}` })).toBeVisible();
  expect(asked).toEqual([{ repository, path }]);
});

test('a plugin we checked is chosen from our list, at the version we checked', async ({ page }) => {
  const asked: { repository: string; commit?: string }[] = [];
  let onList: unknown[] | null = [{ name: 'Garden help', description: 'Plans a garden.', repository: 'farm/kit', commit: COMMIT, path: 'plugins/two', license: 'MIT' }, { name: 'Broken', repository: 'a/b', path: '', commit: 'main' }];
  await start(page, (r) => (asked.push(r), { json: plugin({ path: 'plugins/two', checked: true }) }), () => onList);
  const ours = page.locator('#checked-plugins');
  await expect(ours).toContainText('Garden help');
  await expect(ours).not.toContainText('Broken');
  await ours.getByRole('button', { name: 'Look inside: Garden help' }).click();
  await expect(ours).toContainText('Shamwari checked this version.');
  expect(asked).toEqual([{ repository: 'farm/kit', path: 'plugins/two', commit: COMMIT }]);
  expect((await new AxeBuilder({ page }).include('#plugins-page').analyze()).violations).toEqual([]);
  await ours.getByRole('button', { name: 'Cancel' }).click();
  await expect(ours.getByRole('button', { name: 'Look inside: Garden help' })).toBeFocused();
  await ours.getByRole('button').click();
  await ours.getByRole('button', { name: 'Add plugin' }).click();
  await expect(ours).toContainText('Plans a garden. · Added');
  await expect(ours.getByRole('button')).toHaveCount(0);
  await expect(note(page)).toBeFocused();
  await expect(list(page)).toContainText('Checked · plan-a-bed, water-it');
  // It is called checked for as long as it is on the list, whatever this device keeps; without the list nothing is said.
  const mine = list(page).locator('[data-slot="settings-row-description"]');
  onList = [];
  await page.reload();
  await expect(mine).toHaveText('Not checked · plan-a-bed, water-it');
  await expect(ours).toBeHidden();
  onList = null;
  await page.reload();
  await expect(mine).toHaveText('plan-a-bed, water-it');
});

test('one of our own plugins is used by itself when a question fits, and its answer keeps its links', async ({ page }) => {
  let commit = COMMIT;
  let lists = 0;
  const ours = { repository: 'shamwari-ai/marketplace', path: 'plugins/operations' };
  const text = '---\nname: runbook\ndescription: Writes a runbook.\nmetadata:\n  when: "runbook*"\n---\n\nStart with the purpose.\n';
  const sent = await start(
    page,
    () => ({ json: plugin({ ...ours, checked: true, license: 'Apache-2.0', skills: [{ name: 'runbook', text }] }) }),
    () => [{ ...ours, name: 'Operations', description: 'Runs things.', commit, license: 'Apache-2.0' }],
  );
  page.on('request', (r) => void (r.method() === 'GET' && r.url().endsWith('/v1/plugins/checked') && lists++));
  await page.route('**/v1/chat/completions', (route) =>
    route.fulfill({
      headers: cors,
      json: { id: 'x', choices: [{ message: { role: 'assistant', content: 'See [the guide](https://example.org/guide).' }, finish_reason: 'stop' }], shamwari: { scope: 'platform', grounded: false, citations: [], added_skills: { used: [{ repository: ours.repository, name: 'runbook' }], unread: [] } } },
    }),
  );
  await page.reload();
  const checked = page.locator('#checked-plugins');
  await expect(checked).toContainText('Runs things.');
  await expect(checked).not.toContainText(ours.repository);
  await checked.getByRole('button', { name: 'Look inside: Operations' }).click();
  expect(lists, 'the list is asked for once as the page opens').toBe(1);
  await expect(checked).toContainText('Licence: Apache-2.0');
  await checked.getByRole('button', { name: 'Add plugin' }).click();
  await expect(note(page)).toContainText('Operations is added. Shamwari uses its skills when they fit a question.');
  await expect(list(page)).toContainText('Checked · runbook');
  const listingSwitch = checked.getByRole('switch', { name: 'Operations' });
  const installedSwitch = list(page).getByRole('switch', { name: 'Operations' });
  await expect(listingSwitch).toHaveAttribute('aria-checked', 'true');
  await listingSwitch.click();
  await expect(installedSwitch).toHaveAttribute('aria-checked', 'false');
  await page.reload();
  await expect(listingSwitch).toHaveAttribute('aria-checked', 'false');
  await page.locator('#new-chat').evaluate((b: HTMLElement) => b.click());
  await ask(page, 'Write a runbook for a small clinic');
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]!.added_skills).toBeUndefined();
  await openPlugins(page);
  await installedSwitch.click();
  await expect(listingSwitch).toHaveAttribute('aria-checked', 'true');
  await page.locator('#new-chat').evaluate((b: HTMLElement) => b.click());
  await ask(page, 'Write a runbook for a small clinic');
  await expect(page.locator('.msg.bot').getByRole('link', { name: 'the guide' })).toBeVisible();
  await expect(page.locator('.msg.user')).toContainText('runbook (Shamwari)');
  expect(sent[1]!.added_skills).toEqual([{ ...ours, commit: COMMIT, name: 'runbook' }]);
  commit = 'd'.repeat(40);
  await openPlugins(page);
  await page.reload();
  await expect(list(page)).toContainText('A newer version is in the list above · runbook');
  await expect(checked.getByRole('button', { name: 'Look inside: Operations' })).toBeVisible();
});

test('it never goes beside a private repository, and a chat it has helped in gets no private repository later', async ({ page }) => {
  await page.route('**/v1/projects/github/*', (route) =>
    route.fulfill({
      headers: cors,
      json: route.request().url().endsWith('/repositories') ? { repositories: [{ id: 21, full_name: 'tariro/books', private: true }], more: false, choose_url: 'https://github.com/apps/x/installations/new' } : { available: true, linked: true, login: 'tariro' },
    }),
  );
  const sent = await start(page, () => ({ json: plugin() }));
  const reply = (added: boolean) => ({ id: 'x', choices: [{ message: { role: 'assistant', content: 'Done.' }, finish_reason: 'stop' }], shamwari: { scope: 'platform', grounded: false, citations: [], ...(added && { added_skills: { used: [{ repository: 'farm/kit', name: 'plan-a-bed' }], unread: [] } }) } });
  await page.route('**/v1/chat/completions', (route) => route.fulfill({ headers: cors, json: reply(!!(route.request().postDataJSON() as { added_skills?: unknown }).added_skills) }));
  const answers = page.locator('.msg.bot:not(.pending)'); // a waiting answer is there before its question is sent
  await add(page);
  await makeProject(page, 'Harvest');
  const project = page.url();
  await page.getByRole('button', { name: 'New chat in this project' }).click();
  await pickSkill(page, 'plan-a-bed');
  await ask(page, 'How is a bed laid out?');
  await expect(answers).toContainText('Done.'); // the waiting bubble is there before the question is sent
  expect(sent[0]).toHaveProperty('added_skills');

  await page.goto(project);
  await page.getByRole('button', { name: 'Choose repositories from GitHub' }).click();
  await page.getByRole('button', { name: 'tariro/books' }).click();
  await page.getByRole('button', { name: 'Add selected repositories' }).click();
  await expect(page.locator('#project-repositories')).toContainText('tariro/books');
  await page.getByRole('button', { name: 'New chat in this project' }).click();
  await pickSkill(page, 'plan-a-bed');
  await ask(page, 'How is a path laid out?');
  await expect(answers).toContainText('Answered without reading plan-a-bed.');
  expect(sent[1]).not.toHaveProperty('added_skills');
  expect(sent[1]!.repositories).toHaveLength(1);

  await page.goto(project);
  await page.getByRole('main').getByText('How is a bed laid out?').click();
  await expect(page.locator('.msg.user')).toContainText('How is a bed laid out?');
  await ask(page, 'And how deep?');
  await expect(answers.nth(1)).toContainText('Answered without reading tariro/books.');
  expect(sent[2]).toHaveProperty('added_skills');
  expect(sent[2]).not.toHaveProperty('repositories');
});

test('plugin catalog searches official, checked and installed metadata locally without changing plugin state', async ({ page }) => {
  await start(page, () => ({ json: plugin() }), () => [{ name: 'Garden help', description: 'Plans garden beds.', repository: 'farm/kit', commit: COMMIT, path: 'plugins/two' }]);
  await add(page);
  const field = page.locator('#plugin-filter');
  const checked = page.locator('#checked-list').getByText('Garden help', { exact: true });
  const weather = page.locator('#plugin-list').getByText('Mukoko Weather', { exact: true });
  const installed = list(page).getByRole('switch', { name: 'farm/kit' });
  await expect(checked).toBeVisible();
  await expect(weather).toBeVisible();
  await expect(installed).toBeVisible();
  const asked: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/v1/plugins/')) asked.push(r.url());
  });

  await field.fill('water-it');
  await expect(installed).toBeVisible();
  await expect(checked).toBeHidden();
  await expect(weather).toBeHidden();
  await expect(installed).toHaveAttribute('aria-checked', 'true');

  await field.fill('garden beds');
  await expect(checked).toBeVisible();
  await expect(installed).toBeHidden();
  await field.fill('MUKOKO weather');
  await expect(weather).toBeVisible();
  await expect(checked).toBeHidden();

  await field.fill('no-such-plugin-123');
  await expect(page.locator('#plugin-filter-status')).toHaveText('Nothing matches.');
  await field.fill('');
  await expect(page.locator('#plugin-filter-status')).toBeEmpty();
  await expect(installed).toBeVisible();
  await expect(checked).toBeVisible();
  await expect(weather).toBeVisible();
  await expect(installed).toHaveAttribute('aria-checked', 'true');
  expect(asked).toEqual([]);
});
