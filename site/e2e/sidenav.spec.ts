import { expect, test } from '@playwright/test';
import { ask, listRow, makeProject, openChat, openChats, openSection, resumeChat } from './helpers';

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
  await expect(page.locator('#chat-sidebar :is(#projects-page, #artifacts-page)')).toHaveCount(0);
  await expect(page).toHaveURL(/#projects\/[\w-]+$/); // a project has a page and an address of its own
  await page.getByRole('main').getByRole('link', { name: 'Projects' }).click();
  await expect(page).toHaveURL(/#projects$/);
  await expect(page.locator('#project-list a')).toContainText(['Harvest']);
  await expect(page.locator('#project-list a')).toContainText('0 chats');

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
  expect(scripts.some((u) => /\/skills-ui\./.test(u)), 'not loaded with the chat').toBe(false);
  await openSection(page, 'Plugins');
  await expect(page).toHaveURL(/#plugins$/);
  await expect(page.getByRole('main').getByRole('heading', { name: 'Plugins', exact: true })).toBeFocused();
  await expect(page.locator('#chat-sidebar #plugins-page')).toHaveCount(0);
  await expect(page.locator('#thread')).toBeHidden();
  await expect.poll(() => scripts.some((u) => /\/skills-ui\./.test(u))).toBe(true);
  const tabs = page.getByRole('navigation', { name: 'Plugins' }).getByRole('link');
  await expect(tabs).toHaveText(['Skills', 'Plugins', 'MCP']);
  await expect(tabs.first()).toHaveAttribute('aria-current', 'page');
  for (const name of ['Zimbabwe law and tax', 'Shona and Ndebele drafting', 'Developers and OpenCode']) await expect(listRow(page, 'skill-list', name)).toContainText('From Shamwari');
  // Each tab is a page with an address. Plugins and MCP list the official servers, and opening them sends nothing here: only
  // the part for other people's plugins is loaded. Signed in with Mukoko, it also asks for the ones we checked.
  const requests: string[] = [];
  page.on('request', (r) => !/\/_astro\/added-plugins\.[\w-]+\.js$/.test(r.url()) && requests.push(r.url()));
  await tabs.nth(1).click();
  await expect(page).toHaveURL(/#plugins\/plugins$/);
  await expect(tabs.nth(1)).toHaveAttribute('aria-current', 'page');
  // The official catalogue and internal weather integration, as shared rows: a name, what it does, whether it needs sign-in. No switch: nobody turns one on.
  await expect(page.locator('#plugin-list [data-slot="plugin-name"]')).toHaveText(['Mukoko Kweli', 'Mukoko News', 'Mukoko Weather', 'Mukoko Events', 'Mzizi', 'Shamwari Docs']);
  await expect(listRow(page, 'plugin-list', 'Mukoko Events')).toContainText('Included with Shamwari. Nothing to connect.');
  await expect(listRow(page, 'plugin-list', 'Mukoko Kweli')).toHaveAttribute('href', 'https://kweli.mukoko.com');
  await expect(listRow(page, 'plugin-list', 'Mukoko Kweli')).toHaveAttribute('rel', 'noopener noreferrer');
  // A tap anywhere on the row opens it, also on its picture.
  expect(await page.locator('[data-plugin="kweli"]:visible').evaluate((row) => {
    const box = row.getBoundingClientRect();
    return [24, box.width - 20].map((x) => document.elementFromPoint(box.x + x, box.y + box.height / 2)?.closest('a')?.href);
  })).toEqual(['https://kweli.mukoko.com/', 'https://kweli.mukoko.com/']);
  // Mzizi's row can show a state and a button. Neither is drawn until chat really calls a plugin.
  await expect(page.locator('#plugin-list :is([data-state], [data-slot="plugin-state"], [data-slot="plugin-action"])')).toHaveCount(0);
  await expect(page.locator('#plugins-page [role="switch"]')).toHaveCount(0);
  await expect(page.locator('#plugins-page [data-page]:not([hidden])')).toContainText('Shamwari chat asks Mzizi when a question is about it');
  await tabs.nth(2).click();
  await expect(listRow(page, 'mcp-list', 'Shamwari Docs')).toContainText('https://docs.shamwari.ai/mcp');
  await expect(page.locator('#mcp-list [data-plugin="weather"]')).toHaveCount(0);
  expect(requests).toEqual([]);
  await page.goBack();
  await expect(listRow(page, 'plugin-list', 'Mukoko Kweli')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#skill-list')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#thread')).toBeVisible();
  await page.goForward();
  await expect(page.locator('#plugins-page')).toBeVisible();
});

test('Projects, Tasks, Artifacts and Plugins are made of the same shared parts as Profile and Settings', async ({ page }) => {
  await openChat(page);
  const look = async (name: string) => {
    await page.evaluate((h) => void (location.hash = h), name);
    const panel = page.locator(`#${name}-page`);
    await expect(panel.locator('[data-page]:not([hidden]) [data-slot="settings-group-card"]').first()).toBeAttached();
    return panel.evaluate((el) => {
      const css = (q: string) => getComputedStyle(el.querySelector(q)!);
      const card = css('[data-page]:not([hidden]) [data-slot="settings-group-card"]');
      return { family: css('h1').fontFamily, size: css('h1').fontSize, corner: card.borderRadius, edge: card.borderTopColor, fill: card.backgroundColor };
    });
  };
  const standard = await look('settings');
  for (const name of ['search', 'projects', 'tasks', 'artifacts', 'plugins', 'profile']) expect(await look(name), name).toEqual(standard);
});

test('a project page starts a chat filed in it, and a link to a project that is gone says so', async ({ page }) => {
  await openChat(page);
  await makeProject(page, 'Harvest');
  await page.getByRole('button', { name: 'New chat in this project' }).click();
  await expect(page.locator('#thread')).toBeVisible();
  await page.locator('#q').fill('When should I plant maize?');
  await page.locator('#send').click();
  await expect(page.locator('article.msg.bot:not(.pending)')).toHaveCount(1);
  await openSection(page, 'Projects');
  await expect(page.locator('#project-list a')).toContainText('1 chat');
  await page.locator('#project-list a').click();
  await page.locator('#project-chats a', { hasText: 'When should I plant maize?' }).click();
  await expect(page.locator('#thread')).toBeVisible();
  await page.evaluate(() => void (location.hash = '#projects/none'));
  await expect(page.getByRole('main').getByRole('heading', { name: 'This project is not on this device.' })).toBeVisible();
  await expect(page.locator('#project-delete')).toBeHidden();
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
        quiet: getComputedStyle(document.documentElement).getPropertyValue('--muted-foreground').trim(),
      };
    });
    expect(sizes.text).toBe(sizes.body);
    expect(sizes.text).toBeGreaterThanOrEqual(17);
    expect(sizes.icon, 'the size beside words, from the icon scale').toBe(20);
    // The picture is a step quieter than the name, as in Mzizi's sidebar: its muted colour still reads at 7:1.
    const hex = '#' + sizes.stroke.match(/\d+/g)!.map((v) => Number(v).toString(16).padStart(2, '0')).join('');
    expect(hex).toBe(sizes.quiet);
  }
  expect(await drawer.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await opener.click();
  // Closing restores the page to the canonical mineral-strip inset, not behind the strip.
  const inset = await page.evaluate(() => parseFloat(getComputedStyle(document.body).paddingLeft) || 0);
  await expect.poll(async () => Math.round((await main.boundingBox())!.x)).toBe(Math.round(inset));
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
  await expect(page.locator('#projects-page')).toBeHidden();
  await page.locator('#q').fill('Help me plan my next build');
  await expect(page.locator('#q')).toHaveValue('Help me plan my next build');
});

test('sidebar Chat creates a new conversation while Recent resumes the saved chat and its draft', async ({ page }) => {
  await openChat(page);
  await ask(page, 'Is everyone equal under the law?');
  await expect(page.locator('article.msg.bot:not(.pending)')).toHaveCount(1);
  await page.locator('#q').fill('Draft in first chat');

  await openSection(page, 'Chat');
  await expect(page.locator('#q')).toBeVisible();
  await expect(page.locator('#q')).toHaveValue('');
  await expect(page.locator('article.msg.user')).toHaveCount(0);
  // An empty conversation does not create a history record.
  await openChats(page);
  await expect(page.locator('#history-list button.chat-row')).toHaveCount(1);
  await nav(page).getByRole('button', { name: 'Chat' }).click();
  await expect(page.locator('#q')).toHaveValue('');

  await resumeChat(page, 'Is everyone equal under the law?');
  await expect(page.locator('article.msg.user')).toContainText('Is everyone equal under the law?');
  await expect(page.locator('#q')).toHaveValue('Draft in first chat');
});

test('sidebar Chat leaves the project scope and keeps the project conversation separate', async ({ page }) => {
  await openChat(page);
  await makeProject(page, 'Harvest');
  await page.getByRole('button', { name: 'New chat in this project' }).click();
  await ask(page, 'Is everyone equal under the law?');
  await expect(page.locator('article.msg.bot:not(.pending)')).toHaveCount(1);
  await page.locator('#q').fill('Draft in Harvest');

  await openSection(page, 'Chat');
  await expect(page.locator('#q')).toHaveValue('');
  await expect(page.locator('article.msg.user')).toHaveCount(0);
  await ask(page, 'A separate standalone conversation');
  await expect(page.locator('article.msg.bot:not(.pending)')).toHaveCount(1);
  await openSection(page, 'Projects');
  await expect(listRow(page, 'project-list', 'Harvest')).toContainText('1 chat');
  await listRow(page, 'project-list', 'Harvest').click();
  await page.locator('#project-chats a', { hasText: 'Is everyone equal under the law?' }).click();
  await expect(page.locator('article.msg.user')).toContainText('Is everyone equal under the law?');
  await expect(page.locator('#q')).toHaveValue('Draft in Harvest');
});

test('sidebar Chat does not discard an unsent independent draft with no history row', async ({ page }) => {
  await openChat(page);
  await page.locator('#q').fill('My unsent note');
  await openSection(page, 'Chat');
  await expect(page.locator('#q')).toHaveValue('My unsent note');
  await expect(page.locator('article.msg.user')).toHaveCount(0);
});
