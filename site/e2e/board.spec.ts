import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { makeProject, openChat } from './helpers';

// The board: the same tasks as the lists, by where they stand (src/chat/board-ui.ts).

const go = (page: Page, hash: string) => page.evaluate((to) => void (location.hash = to), hash);
const menuOf = (page: Page, title: string) => page.getByRole('button', { name: `Move ${title}` });
async function move(page: Page, title: string, to: string) {
  await menuOf(page, title).click();
  await page.getByRole('group', { name: `Move ${title}` }).getByRole('button', { name: to }).click();
}
const column = (page: Page, name: 'todo' | 'doing' | 'done') => page.locator(`#board-${name}`);
async function addTask(page: Page, title: string, project?: string) {
  await go(page, '#tasks/edit/new');
  await expect(page.locator('#task-title')).toBeFocused();
  await page.locator('#task-title').fill(title);
  if (project) await page.locator('#task-project').selectOption({ label: project });
  await page.getByRole('button', { name: 'Save task' }).click();
  await expect(page.locator('#task-todo')).toContainText(title);
}

test('a task is moved from its card, the lists agree, and focus stays with it', async ({ page }) => {
  await openChat(page);
  await addTask(page, 'Buy seed');
  await addTask(page, 'Fix the pump');
  await page.getByRole('navigation', { name: 'Tasks' }).getByRole('link', { name: 'Board' }).click();
  await expect(page.getByRole('heading', { name: 'To do 2' })).toBeVisible();
  await expect(column(page, 'doing')).toContainText('Nothing here.');
  await expect(page.locator('#board-needs_you'), 'nothing of a person\'s own stands there').toBeHidden();
  const menu = menuOf(page, 'Buy seed');
  await menu.click();
  const choices = page.getByRole('group', { name: 'Move Buy seed' });
  await expect(choices.locator('[data-slot="action-menu-title"]'), 'on a phone the sheet says what it moves').toHaveText('Move Buy seed');
  await expect(choices.locator('[data-slot="action-menu-title"]')).toBeVisible();
  await expect(choices.getByRole('button', { name: 'To do' })).toHaveAttribute('aria-pressed', 'true');
  const { violations: open } = await new AxeBuilder({ page }).include('#tasks-page').analyze();
  expect(open).toEqual([]);
  // The keyboard alone: into the list, down it, and choose.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(column(page, 'doing')).toContainText('Buy seed');
  await expect(column(page, 'todo')).not.toContainText('Buy seed');
  await expect(menu).toBeFocused();
  await expect(page.locator('#toast')).toHaveText('Moved to Doing.');
  const { violations } = await new AxeBuilder({ page }).include('#tasks-page').analyze();
  expect(violations).toEqual([]);
  await move(page, 'Buy seed', 'Done');
  await expect(column(page, 'done')).toContainText('Buy seed');
  await page.reload();
  await page.waitForSelector('html[data-ready="true"]');
  await expect(column(page, 'done'), 'kept').toContainText('Buy seed');
  await go(page, '#tasks/done');
  await expect(page.locator('#task-finished')).toContainText('Buy seed');
});

test('a project opens its own board, and the board can show any project or all of them', async ({ page }) => {
  await openChat(page);
  await makeProject(page, 'Harvest');
  await addTask(page, 'Order seed', 'Harvest');
  await addTask(page, 'Call home');
  await go(page, '#projects');
  await page.locator('#project-list a').click();
  await page.locator('#project-board').click();
  await expect(column(page, 'todo')).toContainText('Order seed');
  await expect(column(page, 'todo')).not.toContainText('Call home');
  await page.getByRole('combobox', { name: 'Project', exact: true }).selectOption({ label: 'All projects' });
  await expect(column(page, 'todo')).toContainText('Call home');
  await expect(column(page, 'todo').locator('[data-task]', { hasText: 'Order seed' })).toContainText('Harvest');
  await go(page, '#tasks/board/gone');
  await expect(column(page, 'todo'), 'a project that is not here shows them all').toContainText('Call home');
});

test('a move that cannot be saved is put back, and the person is told', async ({ page }) => {
  await openChat(page);
  await addTask(page, 'Buy seed');
  await go(page, '#tasks/board/all');
  await expect(menuOf(page, 'Buy seed')).toBeVisible();
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...a: Parameters<typeof put>) {
      if (this.name === 'tasks') throw new Error('full');
      return put.apply(this, a);
    };
  });
  await move(page, 'Buy seed', 'Doing');
  await expect(page.locator('#toast')).toContainText('could not save');
  await expect(column(page, 'todo')).toContainText('Buy seed');
  await expect(column(page, 'doing')).not.toContainText('Buy seed');
});

test('a card is finished by its box, and opened again from Done', async ({ page }) => {
  await openChat(page);
  await addTask(page, 'Buy seed');
  await go(page, '#tasks/board/all');
  const box = page.getByRole('checkbox', { name: 'Done: Buy seed' });
  await box.click();
  await expect(column(page, 'done')).toContainText('Buy seed');
  await expect(box).toBeChecked();
  await expect(box).toBeFocused();
  await box.click();
  await expect(column(page, 'todo')).toContainText('Buy seed');
});

test('with a mouse a card can be dragged, and long finished work leads to its own page', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openChat(page);
  await addTask(page, 'Buy seed');
  await page.evaluate(async () => {
    const name = (await indexedDB.databases()).map((d) => d.name!).find((n) => n.startsWith('shamwari'))!;
    const db = await new Promise<IDBDatabase>((done) => (Object.assign(indexedDB.open(name), { onsuccess: (e: Event) => done((e.target as IDBOpenDBRequest).result) })));
    const all = db.transaction('tasks', 'readwrite').objectStore('tasks');
    for (let i = 0; i < 11; i++) all.put({ id: `old-${i}`, title: `Old ${i}`, status: 'completed', createdAt: i, updatedAt: i, completedAt: i });
    await new Promise((done) => (all.transaction.oncomplete = done));
    db.close();
  });
  await go(page, '#tasks/board/all');
  await expect(page.getByRole('heading', { name: 'Done 11' })).toBeVisible();
  await expect(column(page, 'done').locator('[data-task]')).toHaveCount(10);
  const tops = await page.locator('#task-board section:visible').evaluateAll((all) => all.map((el) => el.getBoundingClientRect().top));
  expect(new Set(tops).size, 'the three columns stand side by side').toBe(1);
  expect(tops).toHaveLength(3);
  await page.locator('#task-board [data-task]', { hasText: 'Buy seed' }).dragTo(column(page, 'doing'));
  await expect(column(page, 'doing')).toContainText('Buy seed');
  await page.getByRole('link', { name: 'See everything that is done' }).click();
  await expect(page.locator('#task-finished [data-task]')).toHaveCount(11);
});
