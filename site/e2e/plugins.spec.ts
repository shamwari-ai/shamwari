import { expect, test } from '@playwright/test';
import { openChat, openSection } from './helpers';

test('plugin toggles persist across a reload, and MCP copy buttons are labelled', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openChat(page);
  await openSection(page, 'Plugins');
  await page.getByRole('tab', { name: 'Plugins' }).click();
  const kweli = page.locator('#plugin-list .plugin-switch[data-plugin="kweli"]');
  await expect(kweli).toHaveAttribute('aria-checked', 'true');
  await kweli.click();
  await expect(kweli).toHaveAttribute('aria-checked', 'false');

  await page.reload();
  await page.waitForSelector('html[data-ready="true"]');
  await openSection(page, 'Plugins');
  await page.getByRole('tab', { name: 'Plugins' }).click();
  await expect(page.locator('#plugin-list .plugin-switch[data-plugin="kweli"]')).toHaveAttribute('aria-checked', 'false');
  await expect(page.locator('#plugin-list .plugin-switch[data-plugin="docs"]')).toHaveAttribute('aria-checked', 'true');

  await page.getByRole('tab', { name: 'MCP' }).click();
  await page.locator('#mcp-list [data-plugin="docs"]').getByRole('button', { name: 'Copy Cursor config' }).click();
  await expect(page.locator('#mcp-list [data-plugin="docs"]').getByRole('button', { name: 'Copied' })).toBeVisible();
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  expect(clip).toContain('https://docs.shamwari.ai/mcp');
});
