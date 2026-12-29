import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ask, listRow, makeProject, openChat, underTheFloor } from './helpers';

// Projects, tasks, artifacts and skills are modules: when one cannot be read, only its own part says so (shamwari#460).

/** From now on this kind of thing cannot be read, until `mend`. */
async function broken(page: Page, table: string) {
  await page.evaluate((name) => {
    const w = window as unknown as { cannotRead?: Set<string> };
    if (!w.cannotRead) {
      const real = IDBObjectStore.prototype.getAll;
      IDBObjectStore.prototype.getAll = function (this: IDBObjectStore, ...a: []) {
        if (w.cannotRead!.has(this.name)) throw new DOMException('broken for a test');
        return real.apply(this, a);
      } as typeof real;
      w.cannotRead = new Set();
    }
    w.cannotRead.add(name);
  }, table);
}
const mend = (page: Page) => page.evaluate(() => (window as unknown as { cannotRead: Set<string> }).cannotRead.clear());
const go = (page: Page, to: string) => page.evaluate((hash) => void (location.hash = hash), to);
const again = { name: 'Try again', exact: true };

test('tasks that cannot be read take one card with them, not the project, the panel or the chat', async ({ page }) => {
  await openChat(page);
  await ask(page, 'Is everyone equal under the law?');
  await expect(page.locator('article.msg.bot .cite').first()).toBeVisible();
  await makeProject(page, 'Harvest');
  const address = await page.evaluate(() => location.hash);
  await go(page, 'projects');
  await broken(page, 'tasks');
  await go(page, address);
  const one = page.locator('#projects-page [data-page="projects/*"]');
  await expect(one.getByRole('heading', { name: 'Harvest' })).toBeVisible();
  await expect(one.locator('#project-tasks')).toContainText('This part could not be opened');
  await expect(one.locator('#project-chats')).toContainText('No chats');
  await expect(one.getByRole('button', again)).toHaveCount(1);
  expect((await new AxeBuilder({ page }).include('#projects-page').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);
  expect(await underTheFloor(page)).toEqual([]);

  // Still broken: it says so again, and the button keeps the focus. Then it works.
  await one.getByRole('button', again).click();
  await expect(one.getByRole('button', again)).toBeFocused();
  await mend(page);
  await one.getByRole('button', again).click();
  await expect(one.locator('#project-tasks')).toContainText('No tasks');
  await expect(one.getByRole('button', again)).toHaveCount(0);

  await go(page, '');
  await broken(page, 'tasks');
  await page.getByRole('button', { name: 'This chat', exact: true }).click();
  const panel = page.locator('#side-panel');
  await expect(panel.locator('#chat-sources a').first()).toBeVisible();
  await panel.getByRole('link', { name: 'Tasks', exact: true }).click();
  await expect(panel.locator('#chat-tasks')).toContainText('This part could not be opened');
  await page.keyboard.press('Escape');
  await ask(page, 'And the right to privacy?');
  await expect(page.locator('article.msg.bot')).toHaveCount(2);
});

for (const [table, section] of [['projects', 'projects'], ['tasks', 'tasks'], ['artifacts', 'artifacts']] as const) {
  test(`${section} that cannot be read say so on their own page, and the message box still works`, async ({ page }) => {
    await openChat(page);
    await page.locator('#q').fill('A question I am still writing');
    await broken(page, table);
    await go(page, section);
    const shown = page.locator(`#${section}-page`);
    await expect(shown.getByText('This part could not be opened').first()).toBeVisible();
    await expect(shown.getByText(/^No (projects|tasks|artifacts)|yet\b/).filter({ visible: true })).toHaveCount(0); // never "nothing here" about what was not read
    await go(page, 'settings');
    await expect(page.locator('#settings-page h1').first()).toBeVisible();
    await go(page, 'profile');
    await expect(page.locator(`#profile-page a[href="#${section}"] [data-slot="settings-row-description"]`)).toHaveText('…');
    await go(page, '');
    await expect(page.locator('#q')).toHaveValue('A question I am still writing');
    await page.locator('#send').click();
    await expect(page.locator('article.msg.bot')).toHaveCount(1);
  });
}

test('a board whose tasks cannot be read says so in place of its columns, and opens on Try again', async ({ page }) => {
  await openChat(page);
  await go(page, 'tasks');
  await broken(page, 'tasks');
  await go(page, 'tasks/board/all');
  const board = page.locator('#tasks-page');
  await expect(board.getByRole('button', again)).toHaveCount(1);
  await expect(board.locator('#board-todo')).toBeHidden();
  await mend(page);
  await board.getByRole('button', again).click();
  await expect(board.locator('#board-todo')).toContainText('Nothing here.');
});

test('a page about one thing that cannot be read says so in place of itself, and opens on Try again', async ({ page }) => {
  await openChat(page);
  await makeProject(page, 'Harvest');
  const address = await page.evaluate(() => location.hash);
  await go(page, 'projects');
  await expect(listRow(page, 'project-list', 'Harvest')).toBeVisible();
  await broken(page, 'projects');
  await go(page, address);
  const retry = page.locator('#projects-page').getByRole('button', again);
  await expect(retry).toBeFocused();
  await expect(page.getByText('no longer', { exact: false })).toHaveCount(0);
  await mend(page);
  await retry.click();
  await expect(page.getByRole('main').getByRole('heading', { name: 'Harvest', exact: true })).toBeVisible();
});

test('a task is not opened for changing while the projects cannot be read, so it keeps its own', async ({ page }) => {
  await openChat(page);
  await go(page, 'tasks/edit/new');
  await page.locator('#task-title').fill('Buy seed');
  await page.locator('#task-form [type="submit"]').click();
  await listRow(page, 'task-todo', 'Buy seed').click();
  const id = (await page.evaluate(() => location.hash)).split('/')[1]!;
  await broken(page, 'projects');
  await go(page, `tasks/edit/${id}`);
  await expect(page.locator('#task-form')).toBeHidden();
  await expect(page.locator('#tasks-page').getByRole('button', again)).toBeVisible();
});

test('what is being written in a form stays when a later reading fails', async ({ page }) => {
  await openChat(page);
  await go(page, 'tasks/edit/new');
  await page.locator('#task-title').fill('Half a thought');
  await broken(page, 'tasks');
  await page.evaluate(() => dispatchEvent(new Event('offline')));
  await expect(page.locator('#task-title')).toBeVisible();
  await expect(page.locator('#task-title')).toHaveValue('Half a thought');
});

test('chats filed in projects are listed with the others while the projects cannot be read', async ({ page }) => {
  await openChat(page);
  await makeProject(page, 'Harvest');
  await page.getByRole('button', { name: 'New chat in this project' }).click();
  await ask(page, 'When do I plant maize?');
  await expect(page.locator('article.msg.bot')).toHaveCount(1);
  await expect(page.locator('#history-list .chat-row')).toHaveCount(0);
  await broken(page, 'projects');
  await ask(page, 'And beans?');
  await expect(page.locator('article.msg.bot')).toHaveCount(2);
  await expect(page.locator('#history-list .chat-row')).toHaveCount(1);
});
