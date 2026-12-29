import { expect, test } from '@playwright/test';
import { ask, openChat } from './helpers';

test('reopens history at latest and restores the first unread reply, with real answer receipts', async ({ page }) => {
  await openChat(page);
  for (let i = 0; i < 6; i++) {
    await ask(page, `Is everyone equal under the law? ${i}`);
    await expect(page.locator('article.msg.bot:not(.pending)').nth(i)).toBeVisible();
  }
  await expect(page.locator('[data-slot="message-receipt"][title="Answered"]')).toHaveCount(6);
  await page.reload();
  await page.waitForSelector('html[data-ready="true"]');
  await expect.poll(() => page.locator('#thread').evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(64);
  const firstUnread = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('shamwari-chat');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const id = await new Promise<string>((resolve, reject) => {
      const tx = db.transaction('threads', 'readwrite');
      const table = tx.objectStore('threads');
      const all = table.getAll();
      let id = '';
      all.onsuccess = () => {
        const thread = all.result[0];
        const replies = thread.messages.filter((m: { role: string }) => m.role === 'assistant');
        id = replies[2].id;
        thread.unreadReplyIds = [id, replies[3].id, replies[4].id, replies[5].id];
        table.put(thread);
      };
      tx.oncomplete = () => resolve(id);
      tx.onabort = () => reject(tx.error);
    });
    db.close();
    return id;
  });
  await page.reload();
  await page.waitForSelector('html[data-ready="true"]');
  const divider = page.getByRole('separator', {name: 'New messages'});
  await expect(divider).toBeVisible();
  await expect(divider.locator('xpath=following-sibling::*[1]')).toHaveAttribute('data-id', firstUnread);
  await expect.poll(() => divider.evaluate((el) => {
    const bounds = document.querySelector('#thread')!.getBoundingClientRect();
    return Math.abs(el.getBoundingClientRect().top - bounds.top);
  })).toBeLessThan(100);
  await page.getByRole('button', {name: 'Jump to the latest message'}).click();
  await expect(divider).toHaveCount(0);
  await expect.poll(() => page.locator('#thread').evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(64);
});
