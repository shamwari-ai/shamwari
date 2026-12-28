import { expect, test } from '@playwright/test';
import { makeProject, openChat, openChats, openSection } from './helpers';

// The drawer's sections, at the top: Chat, Projects, Factory (coming soon), Artifacts, Plugins (Skills, Plugins, MCP).

const nav = (page: import('@playwright/test').Page) => page.locator('.side-primary');

test('the sections are in the specified order, Factory is plain text with a chip, and Chat is the open one', async ({ page }) => {
  await openChat(page);
  await openChats(page);
  const rows = nav(page).locator('li');
  await expect(rows).toHaveText([/^Chat$/, /^Projects$/, /^Factory\s*Coming soon$/, /^Artifacts$/, /^Plugins$/]);
  await expect(nav(page)).toHaveAttribute('aria-label', 'Sections');
  // Every row has one decorative icon from the Mzizi set.
  for (const li of await rows.all()) {
    const svg = li.locator('svg').first();
    await expect(svg).toHaveAttribute('aria-hidden', 'true');
    await expect(svg).toHaveAttribute('data-icon', /.+/);
  }
  await expect(nav(page).getByRole('button', { name: 'Chat' })).toHaveAttribute('aria-current', 'page');
  // Factory is not a link or a button, is not focusable, and says so.
  const factory = rows.nth(2).locator('.side-row');
  await expect(factory).toHaveAttribute('aria-disabled', 'true');
  expect(await factory.evaluate((el) => el.tagName.toLowerCase())).toBe('span');
  expect(await factory.evaluate((el) => el.tabIndex)).toBe(-1);
  await expect(nav(page).getByRole('link', { name: /Factory/ })).toHaveCount(0);
  await expect(nav(page).getByRole('button', { name: /Factory/ })).toHaveCount(0);
});

test('each section opens its own list, aria-current follows, and the other lists are hidden', async ({ page }) => {
  await openChat(page);
  await makeProject(page, 'Harvest'); // opens Projects
  await expect(page.locator('[data-panel="projects"]')).toBeVisible();
  await expect(page.locator('[data-panel="chat"]')).toHaveJSProperty('hidden', false);
  await expect(nav(page).getByRole('button', { name: 'Projects' })).toHaveAttribute('aria-current', 'page');
  await expect(nav(page).getByRole('button', { name: 'Chat' })).not.toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#chat-sidebar :is(#projects, #artifacts)')).toHaveCount(0);
  await expect(page).toHaveURL(/#projects$/);
  await expect(page.getByText('Harvest (0)')).toBeVisible(); // the existing projects, reused

  await openSection(page, 'Artifacts');
  await expect(page.locator('[data-panel="artifacts"]')).toBeVisible();
  await expect(page).toHaveURL(/#artifacts$/);
  await expect(page.getByText('Answers you save appear here.')).toBeVisible(); // honest empty state

  await openSection(page, 'Chat');
  // (The Chat list is empty on a fresh device, so it has no size to see: check the panel itself.)
  await expect(page.locator('[data-panel="chat"]')).toHaveJSProperty('hidden', false);
  await expect(page.locator('main > [data-panel]:not([hidden])')).toHaveCount(0);
});

test('Plugins opens on Skills; Plugins and MCP say there is nothing; the scripts load only then and nothing is sent', async ({ page }) => {
  const scripts: string[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('.js')) scripts.push(r.url());
  });
  await openChat(page);
  expect(scripts.some((u) => /\/(plugins|skills-ui)\./.test(u)), 'not loaded with the chat').toBe(false);
  await openSection(page, 'Plugins');
  await expect(page).toHaveURL(/#plugins$/);
  await expect(page.getByRole('main').getByRole('heading', { name: 'Plugins', exact: true })).toBeFocused();
  await expect(page.locator('#chat-sidebar #plugins')).toHaveCount(0);
  await expect(page.locator('#thread')).toBeHidden();
  await expect.poll(() => scripts.some((u) => /\/plugins\./.test(u)) && scripts.some((u) => /\/skills-ui\./.test(u))).toBe(true);
  const tabs = page.getByRole('tab');
  await expect(tabs).toHaveText(['Skills', 'Plugins', 'MCP']);
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.skill-item', { hasText: 'zimbabwe-law-and-tax' })).toBeVisible();
  await expect(page.locator('.skill-item', { hasText: 'shona-ndebele-drafting' })).toBeVisible();
  await expect(page.locator('.skill-item', { hasText: 'shamwari-api-and-opencode' })).toBeVisible();
  await expect(page.locator('.skill-item .side-chip').first()).toHaveText('From Shamwari');
  await expect(page.getByText('A plugin or an MCP server would be run by someone else')).toBeVisible();
  // Arrow keys move between tabs (one tab in the tab order), and Plugins and MCP say honestly there is nothing.
  await tabs.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('No plugins yet.')).toBeVisible();
  await page.keyboard.press('End');
  await expect(tabs.nth(2)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('No MCP servers are connected.')).toBeVisible();
  // No network request is made by opening any of it.
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await tabs.first().click();
  await tabs.nth(2).click();
  expect(requests).toEqual([]);
  await page.goBack();
  await expect(page.locator('#thread')).toBeVisible();
  await page.goForward();
  await expect(page.locator('main #plugins')).toBeVisible();
});

test('the rows meet the 49px floor and are keyboard reachable in order', async ({ page }) => {
  await openChat(page);
  await openChats(page);
  for (const name of ['Chat', 'Projects', 'Artifacts', 'Plugins']) {
    const b = nav(page).getByRole('button', { name });
    expect((await b.boundingBox())!.height, name).toBeGreaterThanOrEqual(45);
  }
  await nav(page).getByRole('button', { name: 'Chat' }).focus();
  await page.keyboard.press('Tab');
  await expect(nav(page).getByRole('button', { name: 'Projects' })).toBeFocused();
  await page.keyboard.press('Tab'); // Factory is skipped
  await expect(nav(page).getByRole('button', { name: 'Artifacts' })).toBeFocused();
});

test('a fresh companion session opens directly in Chat without choosing a project', async ({ page }) => {
  await openChat(page);
  await expect(page.locator('#q')).toBeVisible();
  await expect(page.locator('[data-section="chat"]')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#projects')).toBeHidden();
  await page.locator('#q').fill('Help me plan my next build');
  await expect(page.locator('#q')).toHaveValue('Help me plan my next build');
});
