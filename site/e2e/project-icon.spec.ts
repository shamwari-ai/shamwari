import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { openChat } from './helpers';

// A project's icon and colour: names from the set the Mukoko apps share, stored as names only (src/chat/project-icon.ts).

const go = (page: Page, hash: string) => page.evaluate((to) => void (location.hash = to), hash);
const stored = (page: Page) =>
  page.evaluate(async () => {
    const name = (await indexedDB.databases()).map((d) => d.name!).find((n) => n.startsWith('shamwari'))!;
    const db = await new Promise<IDBDatabase>((done) => Object.assign(indexedDB.open(name), { onsuccess: (e: Event) => done((e.target as IDBOpenDBRequest).result) }));
    const all = await new Promise<Array<{ id: string; icon?: string; tone?: string }>>((done) => {
      const read = db.transaction('projects').objectStore('projects').getAll();
      read.onsuccess = () => done(read.result);
    });
    db.close();
    return all;
  });
const drawn = (page: Page, where: string) => page.locator(`${where} svg use`).first();

test('a project is given an icon and a colour, seen before it is saved and wherever it is listed', async ({ page }) => {
  await openChat(page);
  await go(page, '#projects/edit/new');
  await page.locator('#project-name').fill('North field');
  await expect(page.locator('#project-preview')).toContainText('North field');
  await expect(page.locator('#project-icons input')).toHaveCount(41);
  await page.getByRole('radio', { name: 'Agriculture' }).check();
  await expect(page.getByRole('radio', { name: 'Gold' }), 'an icon brings its own colour').toBeChecked();
  await page.getByRole('radio', { name: 'Malachite' }).check();
  await page.getByRole('radio', { name: 'Environment & Climate' }).check();
  await expect(page.getByRole('radio', { name: 'Malachite' }), 'a colour the person chose stays').toBeChecked();
  await page.getByRole('radio', { name: 'Agriculture' }).check();
  await expect(drawn(page, '#project-preview')).toHaveAttribute('href', '/chat/pages/project-icons.svg#agriculture');
  await expect(page.locator('#project-preview svg').first()).toHaveAttribute('data-tone', 'malachite');
  // Tall enough to hold the form: axe takes a link below the fold of a panel that scrolls for a broken skip link.
  await page.setViewportSize({ width: 390, height: 1600 });
  const { violations } = await new AxeBuilder({ page }).include('#project-form').analyze();
  expect(violations).toEqual([]);
  const small = await page.locator('.page-pick').evaluateAll((all) => all.filter((el) => el.getBoundingClientRect().width < 44.9 || el.getBoundingClientRect().height < 44.9).length);
  expect(small, 'each choice is a whole fingertip').toBe(0);
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { name: 'North field', exact: true })).toBeVisible();
  expect(await stored(page)).toMatchObject([{ icon: 'agriculture', tone: 'malachite' }]);
  await go(page, '#projects');
  await expect(drawn(page, '#project-list')).toHaveAttribute('href', /#agriculture$/);
  const res = await page.request.get('/chat/pages/project-icons.svg');
  expect(res.ok()).toBe(true);
  expect((await res.text()).match(/<symbol /g)).toHaveLength(40);
});

test('cancel changes nothing, and going back to the folder takes the icon away', async ({ page }) => {
  await openChat(page);
  await go(page, '#projects/edit/new');
  await page.locator('#project-name').fill('Music lessons');
  await page.getByRole('radio', { name: 'Music', exact: true }).check();
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.locator('#project-edit').click();
  await expect(page.getByRole('radio', { name: 'Music', exact: true })).toBeChecked();
  await page.getByRole('radio', { name: 'Football' }).check();
  await page.getByRole('link', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { name: 'Music lessons', exact: true })).toBeVisible();
  expect(await stored(page)).toMatchObject([{ icon: 'music', tone: 'tanzanite' }]);
  await page.locator('#project-edit').click();
  await page.getByRole('radio', { name: 'Folder' }).check();
  await page.getByRole('radio', { name: 'Plain' }).check();
  await page.getByRole('button', { name: 'Save project' }).click();
  await expect(page.getByRole('heading', { name: 'Music lessons', exact: true })).toBeVisible();
  const [one] = await stored(page);
  expect([one!.icon, one!.tone]).toEqual([undefined, undefined]);
});

test('an icon this version does not know is drawn as a folder and kept when the name is changed', async ({ page }) => {
  await openChat(page);
  await go(page, '#projects/edit/new');
  await page.locator('#project-name').fill('Bees');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { name: 'Bees', exact: true })).toBeVisible();
  await page.evaluate(async () => {
    const name = (await indexedDB.databases()).map((d) => d.name!).find((n) => n.startsWith('shamwari'))!;
    const db = await new Promise<IDBDatabase>((done) => Object.assign(indexedDB.open(name), { onsuccess: (e: Event) => done((e.target as IDBOpenDBRequest).result) }));
    const all = db.transaction('projects', 'readwrite').objectStore('projects');
    const read = all.getAll();
    read.onsuccess = () => all.put({ ...read.result[0], icon: 'beekeeping', tone: 'honey' });
    await new Promise((done) => (all.transaction.oncomplete = done));
    db.close();
  });
  await go(page, '#projects');
  await expect(page.locator('#project-list svg path').first()).toBeAttached();
  await expect(page.locator('#project-list svg use')).toHaveCount(0);
  await page.locator('#project-list a').click();
  await page.locator('#project-edit').click();
  await page.locator('#project-name').fill('Bee hives');
  await page.getByRole('button', { name: 'Save project' }).click();
  await expect(page.getByRole('heading', { name: 'Bee hives', exact: true })).toBeVisible();
  expect(await stored(page)).toMatchObject([{ icon: 'beekeeping', tone: 'honey' }]);
});
