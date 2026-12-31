import { expect, test } from '@playwright/test';
import { ask, openChat } from './helpers';

test.use({ serviceWorkers: 'block' });

test('truncated SSE never becomes a saved answer; same-message replay commits once', async ({ page }) => {
  const keys: string[] = [];
  let attempts = 0;
  await page.route('**/v1/chat/completions', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    keys.push(route.request().headers()['idempotency-key']);
    const text = 'data: {"id":"stream-1","choices":[{"delta":{"content":"Recovered answer"},"finish_reason":null}]}\n\n';
    const final = 'data: {"id":"stream-1","choices":[{"delta":{},"finish_reason":"stop"}],"shamwari":{"scope":"platform"}}\n\n';
    await route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'text/event-stream', 'Access-Control-Allow-Origin': '*' },
      body: text + final + (++attempts === 1 ? 'data: [DO' : 'data: [DONE]\n\n'),
    });
  });
  await openChat(page, undefined, { settle: false });
  await ask(page, 'Synthetic reconnect question');
  await expect(page.locator('article.queued')).toContainText('Synthetic reconnect question');
  await expect(page.locator('article.msg.bot:not(.pending)')).toHaveCount(0);
  await page.getByRole('button', { name: 'Send now' }).click();
  await expect(page.locator('article.msg.bot:not(.pending)')).toHaveCount(1);
  await expect(page.locator('article.msg.bot:not(.pending)')).toContainText('Recovered answer');
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  await page.reload();
  await page.waitForSelector('html[data-ready="true"]');
  await expect(page.locator('article.msg.bot:not(.pending)')).toHaveCount(1);
});
