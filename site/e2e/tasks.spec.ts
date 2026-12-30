import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ask, makeProject, newChat, openChat, openChats, openSection, openPrivacy } from './helpers';

// A person's own tasks: write one, find it, finish it. They are kept on this device like the chats (src/chat/tasks-ui.ts).

const main = (page: Page) => page.locator('#tasks-page [data-page]:not([hidden])');
const row = (page: Page, title: string) => main(page).locator('[data-task]', { hasText: title });
const openTasks = async (page: Page) => {
  await page.evaluate(() => void (location.hash = '#tasks'));
  await expect(page.locator('#tasks-page [data-page="tasks"]')).toBeVisible();
};
async function addTask(page: Page, title: string) {
  await openTasks(page);
  await page.locator('#tasks-page').getByRole('link', { name: 'New task' }).click();
  await expect(page.locator('#task-title')).toBeFocused();
  await page.locator('#task-title').fill(title);
  await page.getByRole('button', { name: 'Save task' }).click();
  await expect(row(page, title)).toBeVisible();
}

test('a task is written, survives a reload, is finished by its box, and can be opened again', async ({ page }) => {
  await openChat(page);
  await openTasks(page);
  await expect(main(page)).toContainText('No tasks yet.');
  await addTask(page, 'Buy seed');
  await addTask(page, 'Fix the pump');
  await page.reload();
  await page.waitForSelector('html[data-ready="true"]');
  await openTasks(page);
  // click, not check: the row leaves this list as soon as it is ticked, so there is no box left to read back.
  await row(page, 'Buy seed').getByRole('checkbox', { name: 'Done: Buy seed' }).click();
  await expect(row(page, 'Buy seed')).toHaveCount(0);
  await expect(row(page, 'Fix the pump').getByRole('checkbox'), 'focus carries on beside it').toBeFocused();
  await page.getByRole('navigation', { name: 'Tasks' }).getByRole('link', { name: 'Done' }).click();
  await expect(row(page, 'Buy seed').getByRole('checkbox')).toBeChecked();
  await row(page, 'Buy seed').getByRole('checkbox').click();
  await expect(main(page)).toContainText('Tasks you finish appear here.');
  await openTasks(page);
  await expect(row(page, 'Buy seed')).toBeVisible();
});

test('search looks in titles, notes and finished tasks', async ({ page }) => {
  await openChat(page);
  await addTask(page, 'Buy seed');
  await addTask(page, 'Fix the pump');
  await row(page, 'Fix the pump').getByRole('link').click();
  await page.locator('#task-edit').click();
  await page.locator('#task-notes').fill('Ask in Masvingo');
  await page.getByRole('button', { name: 'Save task' }).click();
  await expect(main(page)).toContainText('Ask in Masvingo');
  await page.getByRole('button', { name: 'Mark as done' }).click();
  await expect(page.locator('#task-status')).toHaveText('Done');
  await openTasks(page);
  await expect(row(page, 'Fix the pump')).toHaveCount(0);
  const field = page.getByRole('searchbox', { name: 'Search tasks' });
  await expect(field, 'one outline: the shared box draws it, not the field inside').toHaveCSS('border-top-width', '0px');
  await field.fill('masvingo');
  await expect(row(page, 'Fix the pump')).toBeVisible();
  await expect(row(page, 'Buy seed')).toHaveCount(0);
  await page.locator('#tasks-search').fill('zzz');
  await expect(main(page)).toContainText('Nothing matches.');
});

test('a task is started, edited and deleted from its own page', async ({ page }) => {
  await openChat(page);
  await addTask(page, 'Buy seed');
  await row(page, 'Buy seed').getByRole('link').click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.locator('#task-status')).toHaveText('Doing');
  await page.locator('#task-edit').click();
  await expect(page.locator('#task-title')).toHaveValue('Buy seed');
  await page.locator('#task-title').fill('Buy maize seed');
  await page.getByRole('button', { name: 'Save task' }).click();
  await expect(main(page).getByRole('heading', { name: 'Buy maize seed' })).toBeVisible();
  page.once('dialog', (d) => void d.accept());
  await page.locator('#task-delete').click();
  await expect(main(page)).toContainText('No tasks yet.');
  await page.evaluate(() => void (location.hash = '#tasks/none'));
  await expect(main(page).getByRole('heading', { name: 'This task is not on this device.' })).toBeVisible();
  await expect(page.locator('#task-delete')).toBeHidden();
});

test('a task made from a chat keeps the chat and its project, and outlives the project', async ({ page }) => {
  await openChat(page);
  await makeProject(page, 'Harvest');
  await page.getByRole('button', { name: 'New chat in this project' }).click();
  await ask(page, 'When should I plant maize?');
  await expect(page.locator('article.msg.bot:not(.pending)')).toHaveCount(1);
  await page.locator('#chat-menu').click();
  await page.getByRole('button', { name: 'Add a task' }).click();
  await expect(page.locator('#task-project option:checked')).toHaveText('Harvest');
  await page.locator('#task-title').fill('Order seed');
  await page.getByRole('button', { name: 'Save task' }).click();
  await row(page, 'Order seed').getByRole('link').click();
  await expect(page.locator('#task-in')).toHaveText('Harvest');
  await page.locator('#task-chat a', { hasText: 'When should I plant maize?' }).click();
  await expect(page.locator('#thread')).toBeVisible();
  const link = page.locator('#chat-task-links').getByRole('link', { name: 'Order seed' });
  await expect(link).toBeVisible();
  await link.click();
  await expect(page.locator('#task-in')).toHaveText('Harvest');
  await page.locator('#task-chat a', { hasText: 'When should I plant maize?' }).click();
  await expect(page.locator('#thread')).toBeVisible();
  await expect(link).toBeVisible();
  await page.reload();
  await page.waitForSelector('html[data-ready="true"]');
  await expect(link).toBeVisible();
  await newChat(page);
  await expect(page.locator('#chat-task-links')).toBeHidden();
  await openSection(page, 'Projects');
  await page.locator('#project-list a').click();
  page.once('dialog', (d) => void d.accept());
  await page.locator('#project-delete').click();
  await expect(page.locator('#project-list')).toContainText('No projects yet.');
  await openTasks(page);
  await row(page, 'Order seed').getByRole('link').click();
  await expect(page.locator('#task-in')).toHaveText('No project');
});

test('each task opens its own chat and a missing task cannot open one', async ({ page }) => {
  await openChat(page);
  await addTask(page, 'Order seed');
  await row(page, 'Order seed').getByRole('link').click();
  const task = page.url();
  await page.getByRole('button', { name: 'Open task chat' }).click();
  await expect(page.locator('#thread')).toBeVisible();
  await ask(page, 'When should I plant maize?');
  await expect(page.locator('article.msg.bot:not(.pending)')).toHaveCount(1);
  await page.goto(task);
  await page.reload();
  await page.waitForSelector('html[data-ready="true"]');
  await expect(page.locator('#task-transcript')).toContainText('When should I plant maize?');
  await expect(page.locator('#task-transcript [data-from="assistant"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Reply in task chat' }).click();
  await expect(page.locator('#thread')).toContainText('When should I plant maize?');
  await addTask(page, 'Fix pump');
  await row(page, 'Fix pump').getByRole('link').click();
  await expect(page.locator('#task-transcript')).not.toContainText('When should I plant maize?');
  await page.locator('#task-next').click();
  await expect(page.locator('#task-transcript')).toContainText('When should I plant maize?');
  await page.locator('#task-previous').click();
  await expect(page.locator('#task-transcript')).not.toContainText('When should I plant maize?');
  const detail = page.locator('[data-page="tasks/*"]');
  await detail.dispatchEvent('pointerdown', { pointerType: 'touch', pointerId: 1, isPrimary: true, clientX: 220, clientY: 200 });
  await detail.dispatchEvent('pointerup', { pointerType: 'touch', pointerId: 1, isPrimary: true, clientX: 80, clientY: 202 });
  await expect(page.locator('#task-transcript')).toContainText('When should I plant maize?');
  await page.locator('#task-previous').click();
  await expect(page.locator('#task-transcript')).not.toContainText('When should I plant maize?');
  await page.getByRole('button', { name: 'Open task chat' }).click();
  await expect(page.locator('#thread')).not.toContainText('When should I plant maize?');
  await page.evaluate(() => void (location.hash = '#tasks/missing'));
  await expect(page.locator('#task-conversation')).toBeHidden();
});

test('saved task instructions fill the correct chat composer without sending', async ({ page }) => {
  await openChat(page);
  await addTask(page, 'Review seed stocks');
  await row(page, 'Review seed stocks').getByRole('link').click();
  await page.locator('#task-edit').click();
  await page.locator('#task-notes').fill('Check the maize inventory and list shortages.');
  await page.getByRole('button', { name: 'Save task' }).click();
  const instructions = page.getByRole('button', { name: 'Use saved instructions' });
  await expect(instructions).toHaveAttribute('type', 'button');
  await expect(page.locator('#task-transcript')).toHaveAttribute('data-slot', 'chat-messages');
  const action = await instructions.boundingBox();
  const transcript = await page.locator('#task-transcript').boundingBox();
  expect(action).not.toBeNull();
  expect(transcript).not.toBeNull();
  expect(action!.y + action!.height).toBeLessThan(transcript!.y);
  const detail = page.locator('#tasks-page [data-page="tasks/*"]');
  expect(await detail.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(await detail.evaluate((element) => element.clientWidth));
  await instructions.click();
  await expect(page.locator('#q')).toHaveValue('Review seed stocks\n\nCheck the maize inventory and list shortages.');
  await expect(page.locator('article.msg')).toHaveCount(0);
});

test('saved task instructions and unsent source drafts stay in their own chats', async ({ page }) => {
  await openChat(page);
  await ask(page, 'Source chat');
  await expect(page.locator('article.msg.bot:not(.pending)')).toHaveCount(1);
  await page.locator('#q').fill('Unsent source text');
  await addTask(page, 'Inspect inventory');
  await row(page, 'Inspect inventory').getByRole('link').click();
  await page.getByRole('button', { name: 'Use saved instructions' }).click();
  await expect(page.locator('#q')).toHaveValue('Inspect inventory');
  await page.locator('#q').fill('Unsent task text');
  await openTasks(page);
  await row(page, 'Inspect inventory').getByRole('link').click();
  await page.getByRole('button', { name: 'Open task chat' }).click();
  await expect(page.locator('#q')).toHaveValue('Unsent task text');
  await newChat(page);
  await expect(page.locator('#q')).toHaveValue('');
  await openTasks(page);
  await row(page, 'Inspect inventory').getByRole('link').click();
  await page.getByRole('button', { name: 'Open task chat' }).click();
  await expect(page.locator('#q')).toHaveValue('Unsent task text');
  await openChats(page);
  await page.locator('#history-list button.chat-row', { hasText: 'Source chat' }).click();
  await expect(page.locator('#q')).toHaveValue('Unsent source text');
  await openPrivacy(page, 'delete-history');
  await page.getByRole('button', { name: 'Delete everything' }).click();
  await expect(page.locator('#q')).toHaveValue('');
});

test('an unsent new-chat draft is not lost when a task chat is requested', async ({ page }) => {
  await openChat(page);
  await page.locator('#q').fill('Unsent new chat');
  await addTask(page, 'Inspect inventory');
  await row(page, 'Inspect inventory').getByRole('link').click();
  await page.getByRole('button', { name: 'Use saved instructions' }).click();
  await expect(page.locator('#q')).toBeVisible();
  await expect(page.locator('#q')).toHaveValue('Unsent new chat');
  await expect(page.locator('#toast')).toContainText('Finish or clear this unsent draft');
  await expect(page.locator('article.msg')).toHaveCount(0);
  await page.locator('#q').fill('');
  await openTasks(page);
  await row(page, 'Inspect inventory').getByRole('link').click();
  await page.getByRole('button', { name: 'Use saved instructions' }).click();
  await expect(page.locator('#q')).toHaveValue('Inspect inventory');
});

test('opening a task chat cannot overwrite a newer workspace route', async ({ page }) => {
  await openChat(page);
  await addTask(page, 'Race seed');
  await row(page, 'Race seed').getByRole('link').click();
  await expect(page.locator('#task-conversation')).toBeVisible();
  await page.evaluate(() => {
    document.getElementById('task-conversation')!.click();
    location.hash = '#tasks';
  });
  await expect(page.locator('#tasks-page [data-page="tasks"]')).toBeVisible();
  await expect(row(page, 'Race seed')).toBeVisible();
  await expect(page).toHaveURL(/#tasks$/);
});

test('attention dots use the project tone and real saved task state', async ({ page }) => {
  await openChat(page);
  await makeProject(page, 'Harvest');
  await page.locator('#project-task-new').click();
  await page.locator('#task-title').fill('Order seed');
  await page.getByRole('button', { name: 'Save task' }).click();
  await expect(page.locator('#project-tasks')).toContainText('Order seed');
  // Seed an executor state in the test database only. Creating an ordinary task does not start an executor.
  await page.evaluate(async () => {
    const name = (await indexedDB.databases()).find((item) => item.name?.startsWith('shamwari-chat'))?.name;
    if (!name) throw new Error('Task database missing');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(name);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['tasks', 'projects', 'threads'], 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        const tasks = tx.objectStore('tasks');
        const projects = tx.objectStore('projects');
        const list = tasks.getAll();
        list.onsuccess = () => {
          const t = list.result.find((item) => item.title === 'Order seed');
          if (!t) return tx.abort();
          tasks.put({ ...t, notes: 'Evidence', status: 'needs_input' });
          const threads = tx.objectStore('threads');
          for (const [id, title, status, unread] of [['fixture-unread', 'Unread task', 'open', true], ['fixture-both', 'Both task', 'needs_input', true], ['fixture-none', 'No marker', 'open', false]] as const) {
            tasks.put({ ...t, id, title, status, notes: unread ? 'Evidence' : undefined });
            if (unread) threads.put({ id, title, updatedAt: 1, messages: [{ id: 'q', role: 'user', text: 'Question', at: 1 }, { id: 'm', role: 'assistant', text: 'Answer ' + 'Readable reply. '.repeat(160), at: 2 }], unreadReplyIds: ['m'], place: 'device' });
          }
          const project = projects.get(t.projectId);
          project.onsuccess = () => {
            if (!project.result) return tx.abort();
            projects.put({ ...project.result, tone: 'malachite' });
          };
        };
      });
    } finally { db.close(); }
  });
  await page.reload();
  await page.waitForSelector('html[data-ready="true"]');
  await openTasks(page);
  const dot = row(page, 'Order seed').getByRole('img', { name: 'Needs your attention' });
  await expect(dot).toBeVisible();
  await expect(dot).toHaveAttribute('data-tone', 'malachite');
  await expect(dot).toHaveAttribute('data-attention', 'needs-attention');
  await expect(row(page, 'Order seed').locator('[data-slot=task-description]')).toHaveText('Evidence');
  await expect(row(page, 'Unread task').locator('[data-attention=unread]')).toHaveAttribute('aria-label', 'New messages');
  await expect(row(page, 'Both task').locator('[data-attention=needs-attention]')).toHaveCount(1);
  await expect(row(page, 'No marker').locator('[data-slot=task-attention], [data-slot=task-description]')).toHaveCount(0);
  await expect(row(page, 'Unread task').getByRole('checkbox')).toBeVisible();
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect.poll(() => dot.evaluate((el) => {
      const actual = getComputedStyle(el).backgroundColor;
      const probe = document.createElement('span');
      probe.style.backgroundColor = 'var(--project-color-malachite)';
      document.body.append(probe);
      const expected = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return actual === expected;
    })).toBe(true);
  }
  await page.evaluate(() => void (location.hash = 'search'));
  await page.locator('#search-all').fill('Unread task');
  await expect(page.locator('#found-tasks [data-attention=unread]')).toBeVisible();
  await page.evaluate(() => void (location.hash = 'projects'));
  await page.locator('#project-list a').click();
  await expect(page.locator('#project-tasks [data-attention=unread]')).toBeVisible();
  await openTasks(page);
  await page.getByRole('navigation', { name: 'Tasks' }).getByRole('link', { name: 'Board' }).click();
  const card = (title: string) => page.locator('#task-board [data-task]', { hasText: title });
  await expect(card('Unread task').locator('[data-attention=unread]')).toBeVisible();
  await expect(card('Both task').locator('[data-attention=needs-attention]')).toHaveCount(1);
  await expect(card('No marker').locator('[data-slot=task-attention], [data-slot=task-description]')).toHaveCount(0);
  await card('Unread task').getByRole('link').click();
  await page.getByRole('button', { name: 'Reply in task chat' }).click();
  await expect(page.locator('#thread')).toBeVisible();
  await expect(page.locator('#thread')).toContainText('Answer');
  const divider = page.getByRole('separator', { name: 'New messages' });
  await expect(divider).toBeVisible();
  await page.getByRole('button', { name: 'Jump to the latest message' }).click();
  await expect(divider).toHaveCount(0);
  await openChats(page);
  await page.locator('.side-primary').getByRole('button', { name: 'Tasks' }).click();
  await expect(row(page, 'Unread task').locator('[data-slot=task-attention]')).toHaveCount(0);
  await page.reload();
  await page.waitForSelector('html[data-ready="true"]');
  await openTasks(page);
  await expect(row(page, 'Unread task').locator('[data-slot=task-attention]')).toHaveCount(0);
});

test('what is being typed is not wiped by something else changing, and a task that cannot be saved keeps its words', async ({ page }) => {
  await openChat(page);
  await openTasks(page);
  await page.locator('#tasks-page').getByRole('link', { name: 'New task' }).click();
  await page.locator('#task-title').fill('Half written');
  await page.evaluate(() => window.dispatchEvent(new HashChangeEvent('hashchange')));
  await expect(page.locator('#task-title')).toHaveValue('Half written');
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...a: Parameters<typeof put>) {
      if (this.name === 'tasks') throw new Error('full');
      return put.apply(this, a);
    };
  });
  await page.getByRole('button', { name: 'Save task' }).click();
  await expect(page.locator('#toast')).toContainText('could not save your task');
  await expect(page.locator('#task-title')).toHaveValue('Half written');
  await expect(page.getByRole('button', { name: 'Save task' })).toBeEnabled();
});

test('the pages fit a small phone, are big enough to tap, and pass axe in light and dark', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openChat(page);
  await addTask(page, 'A long task whose words go on well past the end of one line on a small phone');
  const box = await row(page, 'A long task').locator('label').boundingBox();
  expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(44.9);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    for (const hash of ['#tasks', '#tasks/done', '#tasks/edit/new']) {
      await page.evaluate((x) => void (location.hash = x), hash);
      await expect(page.locator(`#tasks-page [data-page="${hash.slice(1).replace(/new$/, '*')}"]`)).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), hash).toBe(true);
      expect((await new AxeBuilder({ page }).include('#tasks-page').analyze()).violations, `${colorScheme} ${hash}`).toEqual([]);
    }
  }
});

test('the side menu opens Tasks, and the first page asks for nothing from the network', async ({ page }) => {
  await openChat(page);
  await openChats(page);
  const sent: string[] = [];
  await page.locator('.side-primary').getByRole('button', { name: 'Tasks' }).click();
  await expect(main(page)).toContainText('No tasks yet.');
  page.on('request', (r) => sent.push(r.url()));
  await addTask(page, 'Quiet');
  expect(sent).toEqual([]);
});

test('a project has its own tasks, and says how many are left', async ({ page }) => {
  await openChat(page);
  await makeProject(page, 'Harvest');
  const project = page.locator('#projects-page [data-page="projects/*"]');
  await expect(project.locator('#project-tasks')).toContainText('No tasks in this project yet.');
  await expect(project.locator('#project-done')).toBeHidden();
  for (const title of ['Order seed', 'Mend the fence']) {
    await project.locator('#project-task-new').click();
    await expect(page.locator('#task-project option:checked')).toHaveText('Harvest');
    await page.locator('#task-title').fill(title);
    await page.getByRole('button', { name: 'Save task' }).click();
    await expect(project.locator('#project-tasks'), 'back in the project').toContainText(title);
  }
  await addTask(page, 'Not in it');
  await page.goBack();
  await openSection(page, 'Projects');
  await expect(page.locator('#project-list')).toContainText('0 chats · 2 to do');
  await page.locator('#project-list a').click();
  await expect(project).not.toContainText('Not in it');
  await project.getByRole('checkbox', { name: 'Done: Order seed' }).click();
  await expect(project.locator('#project-done')).toContainText('Order seed');
  await expect(project.locator('#project-tasks')).not.toContainText('Order seed');
  // Tall enough to show the whole page: axe takes a link below the edge of a fixed panel (Edit) for a hidden skip link.
  await page.setViewportSize({ width: 360, height: 1600 });
  const { violations } = await new AxeBuilder({ page }).include('#projects-page').analyze();
  expect(violations).toEqual([]);
  await project.getByRole('checkbox', { name: 'Done: Mend the fence' }).click();
  await expect(project.locator('#project-tasks')).toContainText('Nothing left to do.');
});

test('a project says what it is for, can be renamed, and keeps what was typed when it cannot be saved', async ({ page }) => {
  await openChat(page);
  await openSection(page, 'Projects');
  await page.getByRole('link', { name: 'New project' }).click();
  await expect(page.locator('#project-name')).toBeFocused();
  await page.locator('#project-name').fill('  Maize   2026 ');
  await page.getByLabel('What do you want to achieve? (optional)').fill('The north field');
  await page.getByRole('textbox', { name: 'Custom instructions', exact: true }).fill('Prefer measurements in metres.');
  await page.getByRole('button', { name: 'Create project' }).click();
  const project = page.locator('#projects-page [data-page="projects/*"]');
  await expect(project.getByRole('heading', { name: 'Maize 2026', exact: true })).toBeVisible();
  await expect(project).toContainText('The north field');
  await expect(project.locator('#project-instructions-text')).toHaveText('Prefer measurements in metres.');
  await project.locator('#project-pin').click();
  await expect(project.locator('#project-pin')).toHaveText('Unpin project');
  await project.locator('#project-edit').click();
  await expect(page.locator('#project-name')).toHaveValue('Maize 2026');
  await expect(page.locator('#project-instructions')).toHaveValue('Prefer measurements in metres.');
  await page.locator('#project-name').fill('Maize 2027');
  await page.locator('#project-purpose').fill('');
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    Object.assign(window, { mend: () => (IDBObjectStore.prototype.put = put) });
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...a: Parameters<typeof put>) {
      if (this.name === 'projects') throw new Error('full');
      return put.apply(this, a);
    };
  });
  await page.getByRole('button', { name: 'Save project' }).click();
  await expect(page.locator('#toast')).not.toBeEmpty();
  await expect(page.locator('#project-name')).toHaveValue('Maize 2027');
  await page.evaluate(() => void (window as unknown as { mend(): void }).mend());
  await page.getByRole('button', { name: 'Save project' }).click();
  await expect(project.getByRole('heading', { name: 'Maize 2027', exact: true })).toBeVisible();
  await expect(project).not.toContainText('The north field');
  await expect(project.locator('#project-pin'), 'the pin is kept').toHaveText('Unpin project');
  await page.evaluate(() => void (location.hash = '#projects/edit/gone'));
  await expect(page.getByRole('heading', { name: 'This project is not on this device.' })).toBeVisible();
  await expect(page.locator('#project-form')).toBeHidden();
});
