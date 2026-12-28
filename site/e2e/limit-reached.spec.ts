import { expect, test } from '@playwright/test';
import { ask, openChat } from './helpers';

// A used-up limit is not a fault. The person is told which limit it is, when it starts again on their own clock, and that
// nothing of theirs is gone; never a count of seconds.
test.use({ timezoneId: 'Africa/Harare', locale: 'en-GB' });

test('a used-up limit says which one, when it starts again, and keeps the question', async ({ page }) => {
  await openChat(page, 'sk_shamwari_mock_limit');
  await ask(page, 'When do I plant maize?');
  const err = page.locator('.msg.error');
  await expect(err).toContainText('You have used your limit for this week.');
  await expect(err).toContainText(/It starts again: .*4.*00:00/);
  await expect(err).toContainText('Your chats are still here.');
  await expect(err).not.toContainText('seconds');
  await expect(err.getByRole('link', { name: 'See your usage' })).toHaveAttribute('href', '#profile/usage');
  await expect(page.locator('.msg.user')).toContainText('When do I plant maize?');
  await page.reload();
  await page.waitForSelector('html[data-ready="true"]');
  await expect(page.locator('.msg.error')).toContainText('You have used your limit for this week.');
});
