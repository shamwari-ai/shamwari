import { expect, test } from '@playwright/test';
import { ask, listRow, makeProject, newChat, openChat, openChats } from './helpers';

// The shell's console behaviours: history grouped by day with a muted time, search, the title in the top bar, copy under a
// reply, and a send button that waits for text.

test('history is grouped by day, one line per chat with its time, and Search finds what was said', async ({ page }) => {
  await openChat(page);
  await ask(page, 'What does the Constitution say about equality?');
  await expect(page.locator('.cite').first()).toBeVisible();
  await newChat(page);
  await ask(page, 'Is it legal to be searched?');
  await expect(page.locator('article.msg.bot:not(.pending) .cite').first()).toBeVisible();
  await openChats(page);
  await expect(page.locator('#history-list .side-date')).toHaveText(['Today']);
  const rows = page.locator('#history-list button.chat-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.first().locator('.chat-row-when')).not.toHaveText('');
  // One line each: the title is cut with an ellipsis, never wrapped.
  for (const h of await rows.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) expect(h).toBeLessThanOrEqual(50);
  await expect(page.locator('#history-list button.chat-row[aria-current="page"]')).toHaveCount(1);

  // Search is a page of its own: a chat's name, or anything said in it, and nothing is sent while typing.
  await makeProject(page, 'Searched homes');
  await openChats(page);
  await page.locator('#side-search').click();
  const box = page.getByRole('searchbox', { name: 'What are you looking for?' });
  await expect(box).toBeFocused();
  await expect(page.locator('#found-chats')).toBeHidden();
  const sent: string[] = [];
  page.on('request', (r) => sent.push(r.url()));
  await box.fill('SEARCHED');
  await expect(listRow(page, 'found-chats', 'Is it legal to be searched?')).toBeVisible();
  await expect(listRow(page, 'found-projects', 'Searched homes')).toBeVisible();
  await expect(page.locator('#search-status')).toHaveText('2 results');
  await box.fill('discrimination'); // only in an answer
  await expect(page.locator('#found-chats a').first()).toContainText('discrimination');
  await box.fill('maize'); // a skill or a chat, or nothing: never an error
  await box.fill('zzzz');
  await expect(page.locator('#search-status')).toHaveText('Nothing matches.');
  expect(sent.filter((u) => !/\/chat\/_astro\/|\.js$/.test(u))).toEqual([]);
  await box.fill('searched');
  await page.locator('#found-chats a').first().click();
  await expect(page.locator('#thread article.msg.user')).toContainText('searched');
});

test('Search opens a chat at the message that has the words, and marks them', async ({ page }) => {
  await openChat(page);
  for (const q of ['Is it legal to be searched?', 'How do I register a company?', 'Who may vote?', 'What is a fair trial?']) await ask(page, q);
  await expect(page.locator('#thread article.msg.bot:not(.pending)')).toHaveCount(4); // an answer still on its way would move the chat
  await page.evaluate(() => void (location.hash = 'search'));
  await page.locator('#search-all').fill('LEGAL to be');
  await page.locator('#found-chats a').first().click();
  const asked = page.locator('#thread article.msg.user').first();
  await expect(asked).toBeInViewport();
  await expect(page.locator('#thread article.msg.user').last()).not.toBeInViewport();
  expect(await page.evaluate(() => [...(CSS.highlights.get('found') as unknown as Set<Range>)].map(String))).toContain('legal to be');
});

test('Search finds a task by its notes, and it can be ticked there', async ({ page }) => {
  await openChat(page);
  await page.evaluate(() => void (location.hash = 'tasks/edit/new'));
  await page.locator('#task-title').fill('Order seed');
  await page.locator('#task-notes').fill('Drought tolerant maize');
  await page.locator('#task-form [type="submit"]').click();
  await expect(page.locator('#task-todo')).toContainText('Order seed');
  await page.evaluate(() => void (location.hash = 'search'));
  await page.locator('#search-all').fill('maize');
  const found = page.locator('#found-tasks');
  await expect(found).toContainText('Order seed');
  await found.getByRole('checkbox').check();
  await expect(found.getByRole('checkbox')).toBeChecked();
});

test('the chat title is the page heading and shows in the top bar once there is a chat', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openChat(page);
  const title = page.locator('h1#chat-title');
  await expect(title).toHaveText('Shamwari Chat'); // an empty chat: the app name, for screen readers only
  expect(await title.evaluate((el) => el.classList.contains('sr-only'))).toBe(true);
  await ask(page, 'Is it legal to be searched?');
  await expect(title).toHaveText('Is it legal to be searched?');
  expect(await title.evaluate((el) => el.classList.contains('sr-only'))).toBe(false);
  await expect(page.locator('h1:visible')).toHaveCount(1); // the sign-in screen's own h1 is hidden while signed in
});

test('a reply has a quiet Copy action that puts its words on the clipboard', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openChat(page);
  await ask(page, 'Is everyone equal under the law?');
  const answer = page.locator('article.msg.bot:not(.pending)').first();
  await expect(answer.locator('.cite').first()).toBeVisible();
  const text = (await answer.locator('.text').textContent()) ?? '';
  await answer.getByRole('button', { name: 'Copy answer' }).click();
  await expect(answer.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);
});

test('the round send button waits for text; Enter sends and Shift+Enter is a new line', async ({ page }) => {
  await openChat(page);
  await expect(page.locator('#send')).toBeDisabled();
  await expect(page.locator('#send')).toHaveAccessibleName('Send');
  await page.locator('#q').fill('Is it legal to be searched?');
  await expect(page.locator('#send')).toBeEnabled();
  await page.locator('#q').press('Shift+Enter');
  await expect(page.locator('#q')).toHaveValue('Is it legal to be searched?\n');
  await page.locator('#q').press('Backspace');
  await page.locator('#q').press('Enter');
  await expect(page.locator('article.msg.user')).toHaveCount(1);
  await expect(page.locator('#send')).toBeDisabled();
});

test('the composer has one edge: the container, not the text box inside it', async ({ page }) => {
  await openChat(page);
  const box = await page.locator('#q').evaluate((el) => ({ border: parseFloat(getComputedStyle(el).borderTopWidth), bg: getComputedStyle(el).backgroundColor }));
  expect(box.border).toBe(0);
  expect(box.bg).toBe('rgba(0, 0, 0, 0)');
  const edge = () => page.locator('.composer').evaluate((el) => ({ line: getComputedStyle(el).borderTopColor, ring: getComputedStyle(el).boxShadow }));
  const rest = await edge();
  await page.locator('#q').focus();
  const focused = await edge();
  expect(rest.ring).toBe('none');
  expect(focused.ring, 'the ring is the container\'s').toContain(focused.line);
  expect(focused.line).not.toBe(rest.line);
});

test('the chat\'s "..." menu sits by its title and holds pin, project and delete', async ({ page }) => {
  await openChat(page);
  await expect(page.locator('#chat-menu')).toBeHidden(); // no chat yet
  await ask(page, 'Is it legal to be searched?');
  await expect(page.locator('article.msg.bot:not(.pending)')).toBeVisible();
  await expect(page.locator('#chat-tools')).toBeHidden(); // closed: not a toolbar over the thread
  await page.locator('#chat-menu').click();
  await expect(page.locator('#chat-tools')).toBeVisible();
  for (const sel of ['#pin-chat', '#chat-project', '#delete-chat']) await expect(page.locator(sel)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#chat-tools')).toBeHidden();
  // Delete asks first: declining keeps the chat.
  page.once('dialog', (d) => void d.dismiss());
  await page.locator('#chat-menu').click();
  await page.locator('#delete-chat').click();
  await expect(page.locator('article.msg.user')).toHaveCount(1);
});

test('a source shows its whole title in one compact block, with the detail under it', async ({ page }) => {
  await openChat(page);
  await ask(page, 'Is everyone equal under the law?');
  const cite = page.locator('.cite').first();
  await expect(cite).toBeVisible();
  await expect(cite.locator('.badge')).toHaveText('Source');
  // On a phone the title wraps instead of being cut (issue #488): two lines at most here, and none of it hidden.
  const title = cite.locator('.cite-heading');
  expect(await title.evaluate((el) => el.scrollWidth <= el.clientWidth && getComputedStyle(el).whiteSpace !== 'nowrap'), 'the title is not cut').toBe(true);
  expect(await cite.evaluate((el) => el.getBoundingClientRect().height), 'still compact').toBeLessThanOrEqual(90);
  await expect(cite.locator('.cite-meta')).toBeHidden();
  await expect(cite.locator('.cite-link')).toBeVisible();
  await cite.locator('summary').click();
  await expect(cite.locator('.cite-meta')).toBeVisible();
});

test('a chat in the list has its own "..." menu: pin, project, delete', async ({ page }) => {
  await openChat(page);
  await ask(page, 'What does the Constitution say about equality?');
  await expect(page.locator('.cite').first()).toBeVisible();
  await newChat(page);
  await ask(page, 'Is it legal to be searched?');
  await expect(page.locator('article.msg.bot:not(.pending) .cite').first()).toBeVisible();
  await openChats(page);
  const first = page.locator('#history-list li.chat-li').filter({ hasText: 'What does the' });
  await first.locator('.row-more').click();
  await expect(page.locator('#row-menu')).toBeVisible();
  // Pin: the chat moves under Pinned.
  await page.locator('#row-pin').click();
  await expect(page.locator('#pinned-list')).toContainText('What does the');
  await expect(page.locator('#row-menu')).toBeHidden();
  // Delete asks first; declining keeps it, accepting removes only that chat.
  await page.locator('#pinned-list li.chat-li .row-more').click();
  page.once('dialog', (d) => void d.dismiss());
  await page.locator('#row-delete').click();
  await expect(page.locator('#pinned-list')).toContainText('What does the');
  await page.locator('#pinned-list li.chat-li .row-more').click();
  page.once('dialog', (d) => void d.accept());
  await page.locator('#row-delete').click();
  await expect(page.locator('#pinned-list')).not.toContainText('What does the');
  await expect(page.locator('article.msg.user')).toHaveCount(1); // the open chat is untouched
});

test('the shell is pinned to the device: the page itself never moves, only the lists scroll', async ({ page }) => {
  await openChat(page);
  await ask(page, 'What does the Constitution say about equality?');
  await expect(page.locator('.cite').first()).toBeVisible();
  // Safari on iOS lets a finger drag a page whose html and body only say overflow: hidden. A fixed body cannot be dragged.
  const pinned = await page.evaluate(() => {
    const body = getComputedStyle(document.body);
    const html = getComputedStyle(document.documentElement);
    window.scrollTo(400, 400);
    return { position: body.position, overscroll: [html.overscrollBehaviorX, html.overscrollBehaviorY, body.overscrollBehaviorX, body.overscrollBehaviorY], x: window.scrollX, y: window.scrollY, wide: document.scrollingElement!.scrollWidth - document.documentElement.clientWidth };
  });
  expect(pinned.position).toBe('fixed');
  expect(pinned.overscroll).toEqual(['none', 'none', 'none', 'none']);
  expect({ x: pinned.x, y: pinned.y }).toEqual({ x: 0, y: 0 });
  expect(pinned.wide).toBeLessThanOrEqual(0);
});
