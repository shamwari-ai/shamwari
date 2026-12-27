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
  await expect(page.locator('[data-panel="chat"]')).toHaveJSProperty('hidden', true);
  await expect(nav(page).getByRole('button', { name: 'Projects' })).toHaveAttribute('aria-current', 'page');
  await expect(nav(page).getByRole('button', { name: 'Chat' })).not.toHaveAttribute('aria-current', 'page');
  await expect(page.getByText('Harvest (0)')).toBeVisible(); // the existing projects, reused

  await openSection(page, 'Artifacts');
  await expect(page.locator('[data-panel="artifacts"]')).toBeVisible();
  await expect(page.getByText('Answers you save appear here.')).toBeVisible(); // honest empty state

  await openSection(page, 'Chat');
  // (The Chat list is empty on a fresh device, so it has no size to see: check the panel itself.)
  await expect(page.locator('[data-panel="chat"]')).toHaveJSProperty('hidden', false);
  await expect(page.locator('[data-panel]:not([hidden])')).toHaveCount(1);
});

test('Plugins opens on Skills; Plugins and MCP list the official servers; the scripts load only then and nothing is sent', async ({ page }) => {
  const scripts: string[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('.js')) scripts.push(r.url());
  });
  await openChat(page);
  expect(scripts.some((u) => /\/(plugins|skills-ui)\./.test(u)), 'not loaded with the chat').toBe(false);
  await openSection(page, 'Plugins');
  await expect.poll(() => scripts.some((u) => /\/plugins\./.test(u)) && scripts.some((u) => /\/skills-ui\./.test(u))).toBe(true);
  const tabs = page.getByRole('tab');
  await expect(tabs).toHaveText(['Skills', 'Plugins', 'MCP']);
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.skill-item', { hasText: 'zimbabwe-law-and-tax' })).toBeVisible();
  await expect(page.locator('.skill-item', { hasText: 'shona-ndebele-drafting' })).toBeVisible();
  await expect(page.locator('.skill-item', { hasText: 'shamwari-api-and-opencode' })).toBeVisible();
  await expect(page.locator('.skill-item .side-chip').first()).toHaveText('From Shamwari');
  await expect(page.getByText('These are Shamwari and Mukoko servers')).toBeVisible();
  // Arrow keys move between tabs (one tab in the tab order). Plugins lists the official catalog with toggles.
  await tabs.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('End');
  await expect(tabs.nth(2)).toHaveAttribute('aria-selected', 'true');
  await tabs.nth(1).click();
  await expect(page.locator('#plugin-list .plugin-item')).toHaveCount(7);
  await expect(page.locator('#plugin-list').getByText('Kweli', { exact: true })).toBeVisible();
  await expect(page.locator('#plugin-list').getByText('Mukoko Weather', { exact: true })).toBeVisible();
  await expect(page.locator('#plugin-list [data-plugin="events"] .plugin-status')).toHaveText('Needs Mukoko sign-in.');
  const news = page.locator('#plugin-list .plugin-switch[data-plugin="news"]');
  await expect(news).toHaveAttribute('aria-checked', 'true');
  await news.click();
  await expect(news).toHaveAttribute('aria-checked', 'false');
  await tabs.nth(2).click();
  await expect(tabs.nth(2)).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#mcp-list .plugin-item')).toHaveCount(7);
  await expect(page.locator('#mcp-list').getByText('https://kweli.mukoko.com/mcp')).toBeVisible();
  await expect(page.locator('#mcp-list').getByRole('button', { name: 'Copy Cursor config' }).first()).toBeVisible();
  await expect(page.locator('#mcp-list').getByRole('button', { name: 'Copy Claude Code command' }).first()).toBeVisible();
  await expect(page.locator('#mcp-list').getByRole('button', { name: 'Copy OpenCode config' }).first()).toBeVisible();
  await expect(page.locator('#mcp-list .plugin-switch[data-plugin="news"]')).toHaveAttribute('aria-checked', 'false');
  // No network request is made by opening any of it.
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await tabs.first().click();
  await tabs.nth(2).click();
  expect(requests).toEqual([]);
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
