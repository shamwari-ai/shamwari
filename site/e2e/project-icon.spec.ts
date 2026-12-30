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
  await expect(page.locator('#project-icons button')).toHaveCount(53);
  await page.getByRole('button', { name: 'Agriculture' }).click();
  await expect(page.getByRole('button', { name: 'Gold' }), 'an icon brings its own colour').toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#project-tones .project-swatch[data-tone]')).toHaveCount(21);
  await expect(page.getByRole('group', { name: 'Heritage' }).getByRole('button')).toHaveCount(7);
  await expect(page.getByRole('group', { name: 'Experimental' }).getByRole('button')).toHaveCount(7);
  await page.getByRole('button', { name: 'Lagoon' }).click();
  await page.getByRole('button', { name: 'Environment & Climate' }).click();
  await expect(page.getByRole('button', { name: 'Lagoon' }), 'a colour the person chose stays').toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Agriculture' }).click();
  await expect(drawn(page, '#project-preview')).toHaveAttribute('href', '/chat/pages/project-icons.svg#agriculture');
  await expect(page.locator('#project-preview svg').first()).toHaveAttribute('data-tone', 'lagoon');
  // Tall enough to hold the form: axe takes a link below the fold of a panel that scrolls for a broken skip link.
  await page.setViewportSize({ width: 390, height: 1600 });
  const { violations } = await new AxeBuilder({ page }).include('#project-form').analyze();
  expect(violations).toEqual([]);
  const small = await page.locator('.page-pick').evaluateAll((all) => all.filter((el) => el.getBoundingClientRect().width < 44.9 || el.getBoundingClientRect().height < 44.9).length);
  expect(small, 'each choice is a whole fingertip').toBe(0);
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { name: 'North field', exact: true })).toBeVisible();
  expect(await stored(page)).toMatchObject([{ icon: 'agriculture', tone: 'lagoon' }]);
  await go(page, '#projects');
  await expect(drawn(page, '#project-list')).toHaveAttribute('href', /#agriculture$/);
  const res = await page.request.get('/chat/pages/project-icons.svg');
  expect(res.ok()).toBe(true);
  expect((await res.text()).match(/<symbol /g)).toHaveLength(52);
});

test('cancel changes nothing, and going back to the folder takes the icon away', async ({ page }) => {
  await openChat(page);
  await go(page, '#projects/edit/new');
  await page.locator('#project-name').fill('Music lessons');
  await page.getByRole('button', { name: 'Music', exact: true }).click();
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.locator('#project-edit').click();
  await expect(page.getByRole('button', { name: 'Music', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Football' }).click();
  await page.getByRole('link', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { name: 'Music lessons', exact: true })).toBeVisible();
  expect(await stored(page)).toMatchObject([{ icon: 'music', tone: 'tanzanite' }]);
  await page.locator('#project-edit').click();
  await page.getByRole('button', { name: 'Folder' }).click();
  await page.getByRole('button', { name: 'Plain' }).click();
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
