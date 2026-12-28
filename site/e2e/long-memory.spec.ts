import { expect, test } from '@playwright/test';
import { ask, openChat } from './helpers';

// On a plan that remembers whole chats, each answer says how much of the chat goes with the next question
// (gateway/src/memory.ts). When a chat outgrows that, its older part is summarised: for the model only.
interface Sent {
  messages: { role: string; content: string }[];
  summarise?: boolean;
}

for (const [plan, memory] of [['a plan with long memory', 100_000], ['Free', 0]] as const) {
  test(`${plan}: what goes with the fifth question`, async ({ page }) => {
    const sent = await record(page, memory);
    for (let i = 1; i <= 5; i++) await exchange(page, i);
    expect(sent.at(-1)!.messages).toHaveLength(memory ? 9 : 6);
    expect(sent.at(-1)!.messages.at(-1)!.content).toBe('Question 5');
  });
}

test('a chat that outgrows the model is summarised, and the person still sees all of it', async ({ page }) => {
  const sent = await record(page, 200);
  for (let i = 1; i <= 12; i++) await exchange(page, i);
  await expect.poll(() => sent.some((s) => s.summarise)).toBe(true);
  await exchange(page, 13);
  await expect(page.locator('.msg.user')).toHaveCount(13);
  await page.reload();
  await page.waitForSelector('html[data-ready="true"]');
  await expect(page.locator('.msg.user')).toHaveCount(13);
  await exchange(page, 14);
  expect(sent.filter((s) => !s.summarise).at(-1)!.messages.map((m) => m.content)).toContain('A short summary.');
});

async function record(page: import('@playwright/test').Page, memory: number): Promise<Sent[]> {
  const sent: Sent[] = [];
  await page.route('**/v1/chat/completions', async (route) => {
    const body = route.request().postDataJSON() as Sent;
    sent.push(body);
    await route.fulfill({
      headers: { 'Access-Control-Allow-Origin': '*' },
      json: {
        id: `r${sent.length}`,
        choices: [{ message: { role: 'assistant', content: body.summarise ? 'A short summary.' : `Reply ${sent.length}` }, finish_reason: 'stop' }],
        shamwari: { tier: 'economy', scope: 'platform', language: 'en', grounded: false, truncated: false, inference_path: 'gateway', memory_chars: memory, citations: [] },
      },
    });
  });
  await openChat(page);
  return sent;
}

async function exchange(page: import('@playwright/test').Page, i: number): Promise<void> {
  await ask(page, `Question ${i}`);
  await expect(page.locator('.msg.bot:not(.pending)')).toHaveCount(i);
}
