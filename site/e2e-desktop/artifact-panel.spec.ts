import { expect, test } from '@playwright/test';
import { ask, openChat } from '../e2e/helpers';

test('an artifact opens beside chat, expands and preserves an earlier version', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openChat(page);
  await ask(page, 'Is everyone equal under the law?');
  await page.getByRole('button', { name: 'Save answer' }).click();
  const panel = page.locator('#artifact-view');
  await expect(panel).toBeVisible();
  await expect(page.locator('#thread')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-artifact-panel', 'normal');
  const before = (await page.locator('#thread').boundingBox())!.width;
  await page.getByRole('button', { name: 'Expand preview' }).click();
  await expect.poll(async () => (await page.locator('#thread').boundingBox())!.width).toBeLessThan(before);
  const original = await panel.locator('#artifact-text').textContent();
  await panel.getByLabel('Edit as a new version').fill('Updated artifact text.');
  await panel.getByRole('button', { name: 'Save version' }).click();
  await expect(panel.locator('#artifact-text')).toHaveText('Updated artifact text.');
  await panel.getByLabel('Version', { exact: true }).selectOption({ label: '1' });
  await expect(panel.locator('#artifact-text')).toHaveText(original!);
  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.locator('html')).not.toHaveAttribute('data-artifact-panel', /.+/);
});
