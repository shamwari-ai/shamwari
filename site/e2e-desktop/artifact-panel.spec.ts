import { expect, test } from '@playwright/test';
import { ask, openChat } from '../e2e/helpers';

test.beforeEach(({ page }) => page.setViewportSize({ width: 1440, height: 900 }));

test('an artifact opens beside chat, expands and preserves an earlier version', async ({ page }) => {
  await openChat(page);
  await ask(page, 'Is everyone equal under the law?');
  await page.getByRole('button', { name: 'Save answer' }).click();
  const panel = page.locator('#side-panel');
  await expect(panel.locator('#artifact-text')).toBeVisible();
  await expect(page.locator('#thread')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-beside', 'normal');
  const before = (await page.locator('#thread').boundingBox())!.width;
  await page.getByRole('button', { name: 'Wider panel' }).click();
  await expect.poll(async () => (await page.locator('#thread').boundingBox())!.width).toBeLessThan(before);
  const original = await panel.locator('#artifact-text').textContent();
  await panel.getByRole('textbox', { name: 'Edit as a new version' }).fill('Updated artifact text.');
  await panel.getByRole('button', { name: 'Save version' }).click();
  await expect(panel.locator('#artifact-text')).toHaveText('Updated artifact text.');
  await panel.getByLabel('Version', { exact: true }).selectOption({ label: '1' });
  await expect(panel.locator('#artifact-text')).toHaveText(original!);
  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.locator('html')).not.toHaveAttribute('data-beside', /.+/);
});

test('the panel shows what this chat works with, follows the chat, and is remembered', async ({ page }) => {
  await openChat(page);
  await ask(page, 'Is everyone equal under the law?');
  const toggle = page.getByRole('button', { name: 'This chat', exact: true });
  await toggle.click();
  const panel = page.locator('#side-panel');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(panel.locator('#chat-in-project')).toContainText('Not in a project');
  await expect(panel.locator('#chat-sources a').first()).toBeVisible();
  await expect(panel.locator('#chat-files')).toBeHidden();

  // A task from this chat is here too, and can be ticked here.
  await panel.getByRole('link', { name: 'Tasks', exact: true }).click();
  await expect(panel.locator('#chat-tasks')).toContainText('No tasks from this chat yet');
  await panel.getByRole('link', { name: 'New task from this chat' }).click();
  await expect(panel).toBeHidden(); // beside the chat, not beside the pages
  await page.locator('#task-title').fill('Read section 56');
  await page.locator('#task-form [type="submit"]').click();
  await expect(page.locator('#task-todo')).toContainText('Read section 56');
  await page.evaluate(() => void (location.hash = ''));
  await expect(panel).toBeVisible(); // it was open, so it is again
  await panel.getByRole('link', { name: 'Tasks', exact: true }).click();
  const tick = panel.locator('#chat-tasks').getByRole('checkbox');
  await tick.check();
  await expect(tick).toBeChecked();

  // Another chat: nothing of this one is left in it. Asking there goes on with the panel open.
  await page.locator('#new-chat button').click();
  await expect(panel.locator('#chat-tasks')).toContainText('No tasks from this chat yet');
  await page.locator('#q').fill('hello');
  await expect(page.locator('#q')).toHaveValue('hello');

  await page.reload();
  await page.waitForSelector('html[data-ready="true"]');
  await expect(panel).toBeVisible();
  await panel.getByRole('link', { name: 'Context', exact: true }).focus();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(toggle).toBeFocused();
});
