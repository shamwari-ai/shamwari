import { expect, test } from '@playwright/test';
import { ask, openChat } from './helpers';

const id = '@cf/example/text';
const catalog = { object: 'list', data: [
  { id, object: 'model', kind: 'model', display_name: 'Example Chat', provider: 'Workers AI', capabilities: ['chat'] },
  { id: 'image-only', object: 'model', kind: 'model', display_name: 'Image only', capabilities: ['image_generation'] },
  { id: 'legacy', object: 'model', owned_by: 'shamwari' },
] };
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };

test('explicit model is requested for a chat, persists across reload, and switching to Automatic omits model', async ({ page }) => {
  await page.route('**/v1/models', (r) => r.fulfill({ json: catalog, headers: cors }));
  const sent: Record<string, unknown>[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/v1/chat/completions')) sent.push(r.postDataJSON());
  });
  await openChat(page);
  await page.locator('#q').focus();
  await page.locator('#choose-model').click();
  const dialog = page.locator('#model-dialog');
  await expect(dialog.getByRole('button', { name: /Example Chat/ })).toBeVisible();
  await expect(dialog.getByRole('button', { name: /Image only|legacy/ })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Automatic' })).toHaveAttribute('aria-pressed', 'true');
  await dialog.getByRole('button', { name: /Example Chat/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#selected-model')).toHaveText('Example Chat');
  await ask(page, 'Is everyone equal under the law?');
  await expect(page.locator('article.msg.bot').first()).toBeVisible();
  // The answer's row appears before the request event reaches the test, so wait for the request.
  await expect.poll(() => sent[0]?.model).toBe(id);
  await page.reload();
  await page.waitForSelector('html[data-ready="true"]');
  await page.locator('#q').focus();
  await expect(page.locator('#selected-model')).toHaveText('Example Chat');
  await page.locator('#choose-model').click();
  await expect(dialog.getByRole('button', { name: /Example Chat/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.locator('svg[data-icon="check"]'), 'the choice is ticked, not only shaded').toHaveCount(1);
  await expect(dialog.getByRole('button', { name: /Example Chat/ }).locator('svg')).toHaveAttribute('data-icon', 'check');
  await dialog.getByRole('button', { name: 'Automatic' }).click();
  await ask(page, 'And what is the source?');
  const second = () => sent.find((r) => (r.messages as { content: string }[]).at(-1)?.content === 'And what is the source?');
  await expect.poll(second).toBeTruthy();
  expect(second()).not.toHaveProperty('model');
  expect(sent.filter((r) => (r.messages as { content: string }[]).at(-1)?.content === 'Is everyone equal under the law?').every((r) => r.model === id)).toBe(true);
});

test('the model picker does not request anything in offline mode', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('shamwari.offlineMode', '1'));
  const requested: string[] = [];
  page.on('request', (r) => { if (r.url().includes('/v1/')) requested.push(r.url()); });
  await openChat(page);
  await page.locator('#q').focus();
  await page.locator('#choose-model').click();
  await expect(page.locator('#model-status')).toHaveText('Connect to check which models are available.');
  expect(requested).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(page.locator('#model-dialog')).toBeHidden();
});

test('the model picker is in the message box on the narrowest phone, once something is being written', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.route('**/v1/models', (r) => r.fulfill({ json: catalog, headers: cors }));
  await openChat(page);
  await expect(page.locator('#choose-model')).toBeHidden();
  await page.locator('#q').focus();
  await page.locator('#choose-model').click();
  await expect(page.locator('#model-dialog').getByRole('button', { name: /Example Chat/ })).toBeVisible();
});

test('a chosen model that is withdrawn says so, and Try again goes with the new choice', async ({ page }) => {
  await page.route('**/v1/models', (r) => r.fulfill({ json: catalog, headers: cors }));
  const sent: Record<string, unknown>[] = [];
  await page.route('**/v1/chat/completions', async (r) => {
    if (r.request().method() !== 'POST') return r.fallback();
    const body = r.request().postDataJSON() as Record<string, unknown>;
    sent.push(body);
    if (body.model) return r.fulfill({ status: 400, json: { error: 'model_not_available' }, headers: cors });
    return r.fallback();
  });
  await openChat(page);
  await page.locator('#q').focus();
  await page.locator('#choose-model').click();
  const dialog = page.locator('#model-dialog');
  await dialog.getByRole('button', { name: /Example Chat/ }).click();
  await ask(page, 'Is everyone equal under the law?');
  const error = page.locator('article.msg.error');
  await expect(error).toContainText('no longer available');
  await page.locator('#q').focus();
  await page.locator('#choose-model').click();
  await dialog.getByRole('button', { name: 'Automatic' }).click();
  await error.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('article.msg.bot:not(.error) .cite').first()).toBeVisible();
  expect(sent.map((b) => b.model)).toEqual([id, undefined]);
});
