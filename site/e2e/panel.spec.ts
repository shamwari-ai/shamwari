import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { ask, makeProject, openChat, underTheFloor } from './helpers';

// The panel beside the chat, on a phone: a sheet a person opens, which never opens by itself.
test('on a phone the panel is a sheet: it opens from the bar, shows this chat, and closes back to it', async ({ page }) => {
  await openChat(page);
  await ask(page, 'Is everyone equal under the law?');
  await expect(page.locator('article.msg.bot .cite').first()).toBeVisible();
  const panel = page.locator('#side-panel');
  const toggle = page.getByRole('button', { name: 'This chat', exact: true });
  await toggle.click();
  await expect(panel.locator('#chat-sources a').first()).toBeVisible();
  await panel.getByRole('link', { name: 'Artifacts', exact: true }).click();
  await expect(panel.locator('#chat-artifacts')).toContainText('No answers kept from this chat yet');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(toggle).toBeFocused();

  // A way to one of the pages closes it, and it stays closed after a reload.
  await toggle.click();
  await panel.locator('#chat-skills a').first().click();
  await expect(panel).toBeHidden();
  await expect(page.locator('#plugins-page')).toBeVisible();
  await expect(toggle).toBeHidden();
  await page.evaluate(() => void (location.hash = ''));
  await expect(toggle).toBeVisible();
  await expect(panel).toBeHidden();
});

test('removing the open answer goes back to the list, and "Open the chat" is offered only from elsewhere', async ({ page }) => {
  await openChat(page);
  await ask(page, 'Is everyone equal under the law?');
  await page.getByRole('button', { name: 'Save answer' }).click();
  await expect(page.locator('#toast')).toContainText('Saved to Artifacts');
  const panel = page.locator('#side-panel');
  await page.evaluate(() => void (location.hash = 'artifacts'));
  await page.locator('#artifact-list a').first().click();
  await expect(panel.locator('#artifact-open')).toBeVisible();
  await expect(panel.locator('#artifact-project a')).toHaveCount(0);
  await panel.locator('#artifact-open').click();
  await expect(panel).toBeHidden();
  await page.locator('#panel-open').click();
  await panel.getByRole('link', { name: 'Artifacts', exact: true }).click();
  await panel.locator('#chat-artifacts a').first().click();
  await expect(panel.locator('#artifact-text')).toContainText('Section 56');
  await expect(panel.locator('#artifact-open')).toBeHidden();
  await panel.locator('#artifact-remove').click();
  await expect(panel.locator('#chat-artifacts')).toContainText('No answers kept');
});

test('the global artifact library opens the project and chat a saved answer came from', async ({ page }) => {
  await openChat(page);
  await makeProject(page, 'Know my rights');
  const projectUrl = page.url();
  await page.getByRole('button', { name: 'New chat in this project' }).click();
  await ask(page, 'Is everyone equal under the law?');
  await page.getByRole('button', { name: 'Save answer' }).click();
  await expect(page.locator('#toast')).toContainText('Saved to Artifacts');

  const panel = page.locator('#side-panel');
  const projectLink = panel.locator('#artifact-project').getByRole('link', { name: 'Know my rights' });
  const artifact = page.locator('#artifact-list a').filter({ hasText: 'Is everyone equal under the law?' });
  await page.evaluate(() => void (location.hash = 'artifacts'));
  await artifact.click();
  await expect(projectLink).toHaveJSProperty('href', projectUrl);
  await projectLink.click();
  await expect(page).toHaveURL(projectUrl);
  await expect(panel).toBeHidden();
  await expect(page.locator('#project-artifacts a')).toContainText('Is everyone equal under the law?');

  await page.evaluate(() => void (location.hash = 'artifacts'));
  await artifact.click();
  await panel.locator('#artifact-open').click();
  await expect(page.locator('#thread')).toBeVisible();
  await expect(page.locator('#thread')).toContainText('Is everyone equal under the law?');
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`the panel is accessible and holds on a 320px phone, ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 320, height: 568 });
    await openChat(page);
    await ask(page, 'Is everyone equal under the law?');
    await expect(page.locator('article.msg.bot .cite').first()).toBeVisible();
    await page.locator('#panel-open').click();
    await expect(page.locator('#chat-sources a').first()).toBeVisible();
    expect(await underTheFloor(page)).toEqual([]);
    expect((await new AxeBuilder({ page }).include('#side-panel').analyze()).violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
  });
}
