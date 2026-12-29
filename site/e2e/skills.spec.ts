import { expect, test, type Page, type Request } from '@playwright/test';
import { ask, closeChats, listRow, newChat, openChat, openChats, openSection, pickSkill, underTheFloor } from './helpers';

// The Skills tab: Agent Skills (agentskills.io) written in a builder, imported and exported as SKILL.md, kept on this
// device, and turned on chat by chat. Rule 1 (AGENTS.md): a personal-scope skill never leaves the device, and a question
// asked with one on goes as `own_information: true` with no skill text, so the gateway answers it from sources only.

const SKILL_MD = (name: string) => `---\nname: ${name}\ndescription: Keep answers short for a small screen. Use for every answer.\n---\n\n# Short\n\nAnswer in three sentences or fewer.\n`;

async function openSkills(page: Page) {
  await openSection(page, 'Plugins');
  await expect(page.getByRole('navigation', { name: 'Plugins' }).getByRole('link', { name: 'Skills' })).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#skill-new')).toBeVisible();
}

/** Every chat request the page makes, with its body. */
function chatRequests(page: Page) {
  const seen: Record<string, unknown>[] = [];
  page.on('request', (r: Request) => {
    if (r.url().includes('/v1/chat/completions') && r.method() === 'POST') seen.push(r.postDataJSON() as Record<string, unknown>);
  });
  return seen;
}

const heading = (page: Page) => page.locator('#plugins-page [data-page]:not([hidden]) [data-slot="profile-section"] > h2');

async function build(page: Page, name: string, description: string, instructions: string) {
  await page.locator('#skill-new').click();
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Description', { exact: true }).fill(description);
  await page.locator('#skill-body').fill(instructions);
  await page.getByRole('button', { name: 'Save skill' }).click();
  await expect(heading(page)).toHaveText(name); // saved: the skill's own page opens
}

async function importFile(page: Page, text: string, scope?: 'platform') {
  await page.locator('#skill-file').setInputFiles({ name: 'SKILL.md', mimeType: 'text/markdown', buffer: Buffer.from(text) });
  if (scope === 'platform') await page.locator('#skill-scope-platform').check();
}

test('the builder checks the fields live against the spec, and saves a valid skill on this device', async ({ page }) => {
  await openChat(page);
  await openSkills(page);
  await page.locator('#skill-new').click();
  await expect(heading(page)).toHaveText('New skill');
  const name = page.getByLabel('Name', { exact: true });
  await expect(name).toBeFocused();
  // Nothing is shouted at an empty form; a field says what is wrong once it has been typed in.
  await expect(page.locator('#skill-name-err')).toBeHidden();
  await name.fill('Bad Name');
  await expect(page.locator('#skill-name-err')).toHaveText(/Use lowercase letters\..*Use only letters, numbers and hyphens\./);
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await expect(name).toHaveAttribute('aria-describedby', 'skill-name-hint skill-name-err');
  await name.fill('a'.repeat(65));
  await expect(page.locator('#skill-name-err')).toHaveText('65 characters. The most is 64.');
  await name.fill('-x');
  await expect(page.locator('#skill-name-err')).toHaveText('Do not start or end with a hyphen, or put two together.');
  await name.fill('short-answers');
  await expect(page.locator('#skill-name-err')).toBeHidden();
  await expect(name).not.toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#skill-description-count')).toHaveText('0 / 1024');

  // Save with the description missing: focus goes to it and it says why; nothing is saved.
  await page.getByRole('button', { name: 'Save skill' }).click();
  await expect(page.getByLabel('Description', { exact: true })).toBeFocused();
  await expect(page.locator('#skill-description-err')).toHaveText('This is needed.');
  await page.getByLabel('Description', { exact: true }).fill('Keep answers short. Use for every answer.');
  await page.locator('#skill-body').fill('Answer in three sentences or fewer.');
  await page.getByRole('button', { name: 'Save skill' }).click();
  await expect(page.locator('#toast')).toHaveText('Skill saved on this device.');
  await expect(heading(page)).toHaveText('short-answers');
  await expect(page.locator('#skill-kind')).toHaveText('Personal');
  await openSkills(page);
  await expect(listRow(page, 'skill-list', 'short-answers')).toContainText('Personal');

  // Same name again: refused.
  await page.locator('#skill-new').click();
  await page.getByLabel('Name', { exact: true }).fill('short-answers');
  await expect(page.locator('#skill-name-err')).toHaveText('You already have a skill with this name.');
  await page.getByRole('button', { name: 'Cancel' }).click();

  // Kept on this device: still there after a reload.
  await page.reload();
  await page.waitForSelector('html[data-ready="true"]');
  await openSkills(page);
  await expect(listRow(page, 'skill-list', 'short-answers')).toBeVisible();
});

test('RULE 1: with a personal skill on, the question goes as own_information and no skill text leaves the device', async ({ page }) => {
  const sent = chatRequests(page);
  await openChat(page);
  await openSkills(page);
  await build(page, 'my-farm', 'Facts about my farm. Use for farming questions.', 'My farm is 4 hectares near Masvingo. SECRET-FARM-DETAIL');
  await openSection(page, 'Chat');
  await closeChats(page);
  await pickSkill(page, 'my-farm');
  // The question box says what a personal skill means for the answer.
  await expect(page.locator('#skills-note')).toBeVisible();
  await expect(page.locator('#skills-note')).toContainText('answers come from cited sources only');

  await ask(page, 'When should I plant maize?');
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toMatchObject({ own_information: true, scope: 'platform' });
  expect(sent[0]).not.toHaveProperty('skills');
  expect(JSON.stringify(sent[0])).not.toContain('SECRET-FARM-DETAIL');
  expect(JSON.stringify(sent[0])).not.toContain('my-farm');

  // Turned off: the next question is an ordinary one, and the personal question is not carried as its context.
  await page.getByRole('button', { name: 'Turn off' }).click();
  await expect(page.locator('#skills-note')).toBeHidden();
  await ask(page, 'What is the news on maize prices?');
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1]).not.toHaveProperty('own_information');
  const context = JSON.stringify((sent[1] as { messages: unknown[] }).messages);
  expect(context).not.toContain('When should I plant maize?');
});

test('a skill is on per chat: a new chat starts with none on', async ({ page }) => {
  const sent = chatRequests(page);
  await openChat(page);
  await openSkills(page);
  await build(page, 'short-answers', 'Keep answers short. Use for every answer.', 'Three sentences.');
  await openSection(page, 'Chat');
  await closeChats(page);
  await pickSkill(page, 'short-answers');
  await ask(page, 'first question');
  await expect.poll(() => sent.length).toBe(1);
  await newChat(page);
  await expect(page.locator('#skills-note')).toBeHidden();
  await ask(page, 'second question');
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[0]).toMatchObject({ own_information: true });
  expect(sent[1]).not.toHaveProperty('own_information');
});

test('an imported SKILL.md is personal unless the person chooses otherwise; a general one is sent with the question', async ({ page }) => {
  const sent = chatRequests(page);
  await openChat(page);
  await openSkills(page);
  await page.locator('#skill-import').click(); // the button opens the file chooser; the file is set directly below
  await importFile(page, SKILL_MD('short-answers'));
  await expect(heading(page)).toHaveText('Import a SKILL.md');
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('short-answers');
  await expect(page.locator('#skill-scope-personal')).toBeChecked(); // the default
  await page.locator('#skill-scope-platform').check();
  await page.getByRole('button', { name: 'Save skill' }).click();
  await expect(page.locator('#skill-kind')).toHaveText('General');
  await openSection(page, 'Chat');
  await closeChats(page);
  await pickSkill(page, 'short-answers');
  await expect(page.locator('#skills-note')).toHaveText('Skill: short-answers');
  await ask(page, 'When should I plant maize?');
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).not.toHaveProperty('own_information');
  expect(sent[0]).toMatchObject({
    skills: [{ name: 'short-answers', description: 'Keep answers short for a small screen. Use for every answer.', instructions: '# Short\n\nAnswer in three sentences or fewer.' }],
  });
});

test('a skill written here can be general too: then it goes with the question, and editing can make it personal again', async ({ page }) => {
  const sent = chatRequests(page);
  await openChat(page);
  await openSkills(page);
  await page.locator('#skill-new').click();
  await expect(page.locator('#skill-scope-personal')).toBeChecked(); // the default
  await page.getByLabel('Name', { exact: true }).fill('short-answers');
  await page.getByLabel('Description', { exact: true }).fill('Keep answers short.');
  await page.locator('#skill-body').fill('Three sentences.');
  await page.locator('#skill-scope-platform').check();
  await page.getByRole('button', { name: 'Save skill' }).click();
  await expect(page.locator('#skill-kind')).toHaveText('General');
  await openSection(page, 'Chat');
  await closeChats(page);
  await pickSkill(page, 'short-answers');
  await ask(page, 'When should I plant maize?');
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).not.toHaveProperty('own_information');
  expect(sent[0]).toMatchObject({ skills: [{ name: 'short-answers', instructions: 'Three sentences.' }] });
  await openSkills(page);
  await page.locator('#plugins-page').getByText('short-answers').first().click();
  await page.locator('#skill-edit').click();
  await expect(page.locator('#skill-scope-platform')).toBeChecked();
  await page.locator('#skill-scope-personal').check();
  await page.getByRole('button', { name: 'Save skill' }).click();
  await expect(page.locator('#skill-kind')).toHaveText('Personal');
});

test('a file that is not a SKILL.md is refused with the reason; one with fixable problems opens in the form', async ({ page }) => {
  await openChat(page);
  await openSkills(page);
  await importFile(page, '# Just some notes\n');
  await expect(page.locator('#skill-file-error')).toHaveText(/needs a header between two --- lines/);
  await expect(page.locator('#skill-form')).toBeHidden();
  // An uppercase name and an unknown field: shown in the form, and saving leaves the unknown field out.
  await importFile(page, '---\nname: Short-Answers\ndescription: Keep it short.\nversion: 2\n---\nThree sentences.\n');
  await expect(page.locator('#skill-form-error')).toHaveText(/field the standard does not allow: version/);
  await expect(page.locator('#skill-name-err')).toHaveText('Use lowercase letters.');
  await page.getByLabel('Name', { exact: true }).fill('short-answers');
  await page.getByRole('button', { name: 'Save skill' }).click();
  await expect(heading(page)).toHaveText('short-answers');
});

test('edit, export as SKILL.md, and delete', async ({ page }) => {
  await openChat(page);
  await openSkills(page);
  await build(page, 'short-answers', 'Keep answers short.', 'Three sentences.');
  await page.locator('#skill-edit').click();
  await expect(heading(page)).toHaveText('Edit');
  await expect(page.locator('#skill-scope-personal')).toBeChecked(); // the choice made before
  await page.getByLabel('Description', { exact: true }).fill('Keep answers short. Use for every answer.');
  await page.getByRole('button', { name: 'Save skill' }).click();
  await expect(page.locator('#plugins-page')).toContainText('Keep answers short. Use for every answer.');

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('SKILL.md');
  const text = await (await import('node:fs/promises')).readFile((await file.path())!, 'utf8');
  expect(text).toBe('---\nname: short-answers\ndescription: "Keep answers short. Use for every answer."\n---\n\nThree sentences.\n');

  page.once('dialog', (d) => void d.accept());
  await page.locator('#skill-delete').click();
  await expect(listRow(page, 'skill-list', 'Zimbabwe law and tax')).toBeVisible();
  await expect(listRow(page, 'skill-list', 'short-answers')).toHaveCount(0);
});

test('published platform skills are listed, read-only, and sent with the question when picked', async ({ page }) => {
  const sent = chatRequests(page);
  await openChat(page);
  await openSkills(page);
  await listRow(page, 'skill-list', 'Zimbabwe law and tax').click();
  await expect(page.locator('#skill-kind')).toHaveText('From Shamwari');
  await expect(page.locator('#skill-export')).toBeVisible();
  await expect(page.locator('#skill-edit')).toBeHidden();
  await expect(page.locator('#skill-delete')).toBeHidden();
  await openSection(page, 'Chat');
  await closeChats(page);
  await pickSkill(page, 'Zimbabwe law and tax');
  await expect(page.locator('#skills-note')).toHaveText('Skill: Zimbabwe law and tax');
  await ask(page, 'What does the Constitution say about equality?');
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).not.toHaveProperty('own_information');
  const skills = (sent[0] as { skills: { name: string; description: string; instructions: string }[] }).skills;
  expect(skills).toHaveLength(1);
  expect(skills[0]!.name).toBe('zimbabwe-law-and-tax');
  expect(skills[0]!.description).toMatch(/Cite Zimbabwean law/);
  expect(skills[0]!.instructions).toContain('Shamwari cites the instrument');
});

test('Shamwari picks its own skill from the question: nothing is picked first, and the question says which it was', async ({ page }) => {
  const sent = chatRequests(page);
  await openChat(page);
  await ask(page, 'When should I plant maize?');
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).not.toHaveProperty('skills');
  await expect(page.locator('article.msg.user .part')).toHaveCount(0);
  await expect(page.locator('article.msg.bot:not(.pending)')).toHaveCount(1);
  await ask(page, 'What tax do I pay on a second-hand car?');
  await expect.poll(() => sent.length).toBe(2);
  expect((sent[1] as { skills: { name: string }[] }).skills.map((k) => k.name)).toEqual(['zimbabwe-law-and-tax']);
  expect(sent[1]).not.toHaveProperty('own_information');
  await expect(page.locator('article.msg.user .part')).toHaveText('Skill: Zimbabwe law and tax');
  await expect(page.locator('#skills-note'), 'the box keeps nothing: only a skill picked with "/" stays').toBeHidden();
});

test('a skill of the person\'s own is never picked for them, whatever the question says', async ({ page }) => {
  const sent = chatRequests(page);
  await openChat(page);
  await openSkills(page);
  await build(page, 'my-farm', 'Facts about my farm. Use for maize.', 'SECRET-FARM-DETAIL');
  await openSection(page, 'Chat');
  await closeChats(page);
  await ask(page, 'How is the maize on my-farm?');
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).not.toHaveProperty('own_information');
  expect(JSON.stringify(sent[0])).not.toContain('SECRET-FARM-DETAIL');
});

test('the Skills tab meets the Bundu floor: the list, and the builder open with an error showing', async ({ page }) => {
  await openChat(page);
  await openSkills(page);
  await build(page, 'short-answers', 'Keep answers short.', 'Three sentences.');
  expect(await underTheFloor(page), 'skills: one').toEqual([]);
  await openSkills(page);
  expect(await underTheFloor(page), 'skills: list').toEqual([]);
  await page.locator('#skill-import').click();
  await importFile(page, SKILL_MD('Bad'));
  await expect(page.locator('#skill-name-err')).toBeVisible();
  expect(await underTheFloor(page), 'skills: import form with an error').toEqual([]);
});

test.describe('a slow skills file', () => {
  test.use({ serviceWorkers: 'block' }); // so the file is asked for, not found on the device
  test('a chat opened while the skills file is still on its way does not take the question asked in the one before', async ({ page }) => {
    await openChat(page, undefined, { settle: false });
    await page.waitForSelector('html[data-ready="true"]');
    await ask(page, 'first question');
    await expect(page.locator('article.msg.bot:not(.pending)')).toHaveCount(1);
    let asked = false;
    await page.route(/\/skills\.[\w-]+\.js$/, () => void (asked = true)); // never answered: the app stops waiting by itself
    await page.reload();
    await page.waitForSelector('html[data-ready="true"]');
    await newChat(page);
    await ask(page, 'What tax do I pay on a car?');
    await expect.poll(() => asked).toBe(true);
    await openChats(page);
    await page.locator('.chat-row', { hasText: 'first question' }).click();
    await closeChats(page);
    await openChats(page);
    await expect(page.locator('.chat-row', { hasText: 'What tax do I pay' })).toBeVisible();
    const mine = page.locator('#thread article.msg.user');
    await expect(mine, 'the chat opened meanwhile keeps its own questions').toHaveText([/first question/]);
    await page.locator('.chat-row', { hasText: 'What tax do I pay' }).click();
    await expect(mine).toHaveText([/What tax do I pay on a car\?/]);
  });
});
