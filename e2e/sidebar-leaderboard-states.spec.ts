import { expect, test } from '@playwright/test';
import { apiUrl } from './api';

for (const compact of [false, true]) {
  test.describe(compact ? 'iOS leaderboard states' : 'web leaderboard states', () => {
    if (compact) {
      test.use({
        viewport: { width: 393, height: 852 },
        userAgent: 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 ReadfoxApp/1 ReadfoxOS/18',
      });
    }
    for (const empty of [false, true]) {
      test(`unranked reader sees ${empty ? 'reset prompt' : 'top readers'}`, async ({ page }) => {
        await page.route('**/api/stats/leaderboard', (route) =>
          route.fulfill({
            json: {
              weekStart: '2026-11-30',
              weekEnd: '2026-12-06',
              resetsAt: '2026-12-07T00:00:00Z',
              visible: true,
              totalParticipants: empty ? 0 : 1,
              me: null,
              neighbors: [],
              top: empty
                ? []
                : [
                    {
                      rank: 1,
                      minutesRead: 42,
                      language: 'en',
                      displayName: 'Reading Fox',
                      isAnonymous: false,
                      aliasNumber: 1234,
                      isCurrentUser: false,
                    },
                  ],
            },
          }),
        );
        await page.goto('/stats');
        const board = page.getByTestId('weekly-leaderboard');
        await expect(board.getByTestId('leaderboard-unranked')).toBeVisible();
        await expect(board.getByText('Not ranked yet this week', { exact: true })).toBeVisible();
        if (compact) {
          await expect(board.locator('ol')).toHaveCount(0);
          await board.getByRole('button', { name: 'Expand', exact: true }).click();
        }
        await expect(board.getByRole('button', { name: 'View top 20' })).toHaveCount(0);
        await expect(board.getByRole('button', { name: 'Only nearby readers' })).toHaveCount(0);
        if (empty) {
          await expect(board.getByTestId('leaderboard-empty')).toBeVisible();
          await expect(board.locator('ol')).toHaveCount(0);
        } else {
          await expect(board.getByRole('list', { name: 'This week’s top readers' })).toContainText(
            'Reading Fox',
          );
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await board.getByRole('link', { name: 'Go to Library', exact: true }).click();
        await expect(page).toHaveURL('/');
      });
    }
  });
}

test('desktop sidebar utilities and vocabulary header keep routes accessible', async ({
  page,
  request,
}) => {
  await request.put(apiUrl('/api/settings/targetLanguage'), { data: { value: 'en' } });
  try {
    await page.addInitScript(() => localStorage.setItem('lector-target-language', 'en'));
    await page.goto('/vocab');
    const sidebar = page.locator('aside.app-sidebar');
    await expect(sidebar.locator('nav a')).toHaveCount(6);
    await expect(sidebar.getByTestId('vocab-test-nav-link')).toHaveCount(0);
    const testLink = page.locator('.page-header').getByTestId('vocab-test-nav-link');
    await expect(testLink).toBeVisible();
    await testLink.click();
    await expect(page).toHaveURL('/vocab-test');
    await sidebar.getByTestId('sidebar-collapse').click();
    const utilities = sidebar.getByTestId('sidebar-utilities');
    await expect(utilities).toHaveClass(/flex-col/);
    await utilities.getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page).toHaveURL('/settings');
    await expect(utilities.getByRole('link', { name: 'Settings', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
  } finally {
    await request.put(apiUrl('/api/settings/targetLanguage'), { data: { value: 'af' } });
  }
});
