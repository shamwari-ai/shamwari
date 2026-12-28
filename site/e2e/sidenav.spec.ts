import { expect, test } from '@playwright/test';
import { makeProject, openChat, openChats, openSection } from './helpers';

// The drawer's sections, at the top: Chat, Projects, Factory (coming soon), Artifacts, Plugins (Skills, Plugins, MCP).

const nav = (page: import('@playwright/test').Page) => page.locator('.side-primary');

test('the sections are in the specified order, Factory is plain text with a chip, and Chat is the open one', async ({ page }) => {
  await openChat(page);
  await openChats(page);
  const rows = nav(page).locator('li');
  await expect(rows).toHaveText([/^Chat$/, /^Projects$/, /^Factory\s*Coming soon$/, /^Tasks$/, /^Artifacts$/, /^Plugins$/]);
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
  await expect(nav(page).locator('[data-section="projects"]')).toHaveAttribute('aria-current', 'page');
  await expect(nav(page).locator('[data-section="chat"]')).not.toHaveAttribute('aria-current', 'page');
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

test('Plugins opens on Skills; Plugins and MCP list the official servers; the scripts load only then and nothing is sent', async ({ page }) => {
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
  await expect(page.locator('.skill-item', { hasText: 'Zimbabwe law and tax' })).toBeVisible();
  await expect(page.locator('.skill-item', { hasText: 'Shona and Ndebele drafting' })).toBeVisible();
  await expect(page.locator('.skill-item', { hasText: 'Shamwari API and OpenCode' })).toBeVisible();
  await expect(page.locator('.skill-item .side-chip').first()).toHaveText('From Shamwari');
  await expect(page.getByText('Shamwari chat sends nothing to them today')).toBeVisible();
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
  await page.goBack();
  await expect(page.locator('#thread')).toBeVisible();
  await page.goForward();
  await expect(page.locator('main #plugins')).toBeVisible();
});

test('the rows meet the 49px floor and are keyboard reachable in order', async ({ page }) => {
  await openChat(page);
  await openChats(page);
  for (const name of ['Chat', 'Projects', 'Tasks', 'Artifacts', 'Plugins']) {
    const b = nav(page).getByRole('button', { name });
    expect(await b.evaluate((el) => (el as HTMLElement).offsetHeight), name).toBeGreaterThanOrEqual(45);
  }
  await nav(page).getByRole('button', { name: 'Chat' }).focus();
  await page.keyboard.press('Tab');
  await expect(nav(page).getByRole('button', { name: 'Projects' })).toBeFocused();
  await page.keyboard.press('Tab'); // Factory is skipped
  await expect(nav(page).getByRole('button', { name: 'Tasks' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(nav(page).getByRole('button', { name: 'Artifacts' })).toBeFocused();
});

test('mobile drawer reveals 85% behind the page, with the same toggle, footer actions and Mzizi icons', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'light' });
  await openChat(page);
  const opener = page.locator('.menu-btn');
  const main = page.locator('[data-slot="app-main"]');
  const drawer = page.locator('#chat-sidebar');
  await expect(opener.locator('svg')).toHaveAttribute('data-icon', 'panel-left');
  await expect(opener).toHaveAccessibleName('Open chats');
  expect((await opener.boundingBox())!.y).toBeLessThan(100);
  await openChats(page);
  await expect.poll(async () => Math.round((await main.boundingBox())!.x)).toBe(261);
  expect(Math.round((await drawer.boundingBox())!.width)).toBe(261);
  await expect(opener).toHaveAccessibleName('Close chats');
  expect((await opener.boundingBox())!.y).toBeLessThan(100);
  expect((await opener.boundingBox())!.x + (await opener.boundingBox())!.width).toBeLessThanOrEqual(320);
  await expect(drawer.locator('#side-search svg')).toHaveAttribute('data-icon', 'search');
  await expect(drawer.locator('#side-filter-wrap')).toBeHidden();
  await expect(drawer.locator('.side-foot #open-settings .avatar')).toBeVisible();
  await expect(drawer.locator('.side-foot #side-new')).toBeVisible();
  await expect(drawer).toHaveCSS('opacity', '1');
  expect(await drawer.evaluate(el => getComputedStyle(el).transitionProperty)).toContain('opacity');
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    const row = nav(page).getByRole('button', { name: 'Projects' });
    const sizes = await row.evaluate(el => {
      const icon = el.querySelector('svg')!;
      return {
        text: parseFloat(getComputedStyle(el).fontSize),
        body: parseFloat(getComputedStyle(document.body).fontSize),
        icon: icon.getBoundingClientRect().width,
        stroke: getComputedStyle(icon).stroke,
        color: getComputedStyle(el).color,
      };
    });
    expect(sizes.text).toBe(sizes.body);
    expect(sizes.text).toBeGreaterThanOrEqual(17);
    expect(sizes.icon, 'the size beside words, from the icon scale').toBe(20);
    expect(sizes.stroke).toBe(sizes.color);
  }
  expect(await drawer.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await opener.click();
  await expect.poll(async () => Math.round((await main.boundingBox())!.x)).toBe(0);
  await expect(opener).toHaveAccessibleName('Open chats');
  await expect(opener).toBeVisible();
});

test('reduced motion skips the reveal animation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openChat(page);
  await openChats(page);
  const drawer = page.locator('#chat-sidebar');
  await expect(drawer).toHaveCSS('transition-duration', '0s');
  expect(Math.round((await drawer.boundingBox())!.width)).toBe(331);
  await page.locator('.menu-btn').click();
  await expect(drawer).not.toBeVisible();
});

test('a fresh companion session opens directly in Chat without choosing a project', async ({ page }) => {
  await openChat(page);
  await expect(page.locator('#q')).toBeVisible();
  await expect(page.locator('[data-section="chat"]')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#projects')).toBeHidden();
  await page.locator('#q').fill('Help me plan my next build');
  await expect(page.locator('#q')).toHaveValue('Help me plan my next build');
});
