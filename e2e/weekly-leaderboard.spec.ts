import { expect, test } from '@playwright/test';
import { apiUrl } from './api';

test.afterEach(async ({ request }) => {
  await request.patch(apiUrl('/api/profile'), { data: { name: '', leaderboardVisible: true } });
});

test('web opens the leaderboard first and switches between both views', async ({ page }) => {
  await page.goto('/stats');
  const switcher = page.getByRole('group', { name: 'Statistics', exact: true });
  const leaderboardTab = switcher.getByRole('button', { name: 'Weekly leaderboard', exact: true });
  const personalTab = switcher.getByRole('button', { name: 'My stats', exact: true });
  await expect(switcher.getByRole('button')).toHaveText(['Weekly leaderboard', 'My stats']);
  await expect(leaderboardTab).toHaveAttribute('aria-pressed', 'true');
  await expect(personalTab).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('weekly-leaderboard')).toBeVisible();
  await expect(page.getByTestId('weekly-leaderboard').locator('ol')).toBeVisible();
  await expect(page.getByTestId('stats-top-cards')).toHaveCount(0);

  await personalTab.click();
  await expect(personalTab).toHaveAttribute('aria-pressed', 'true');
  await expect(leaderboardTab).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('stats-top-cards')).toBeVisible();
  await expect(page.getByTestId('weekly-leaderboard')).toHaveCount(0);

  await leaderboardTab.click();
  await expect(leaderboardTab).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('weekly-leaderboard')).toBeVisible();
  await expect(page.getByTestId('stats-top-cards')).toHaveCount(0);
});

test('shows a current medal and previous award count', async ({ page }) => {
  const entry = {
    rank: 1,
    minutesRead: 42,
    language: 'en',
    isCurrentUser: true,
    displayName: null,
    isAnonymous: true,
    aliasNumber: 1234,
    medal: 'gold',
    awardCount: 2,
  };
  await page.route('**/api/stats/leaderboard', (route) =>
    route.fulfill({
      json: {
        weekStart: '2026-11-30',
        weekEnd: '2026-12-06',
        resetsAt: '2026-12-07T00:00:00Z',
        visible: true,
        totalParticipants: 1,
        me: {
          ...entry,
          totalParticipants: 1,
          topPercent: 100,
          nextRank: null,
          minutesToNextRank: 0,
        },
        neighbors: [entry],
        top: [entry],
      },
    }),
  );
  await page.goto('/stats');
  const board = page.getByTestId('weekly-leaderboard');
  await expect(board.getByLabel('Gold')).toBeVisible();
  await expect(board.getByText('2 weekly medals')).toBeVisible();
});

test('saves a nickname, ranks it, hides it, and clears back to the anonymous alias', async ({
  page,
}) => {
  await page.goto('/settings');
  const profile = page.getByTestId('profile-name-settings');
  const input = profile.getByRole('textbox', { name: 'Display name' });
  await expect(input).toBeVisible();
  const alias = await input.getAttribute('placeholder');
  await input.fill('  Reading Fox  ');
  await profile.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(profile.getByRole('status')).toHaveText('Saved');
  await expect(input).toHaveValue('Reading Fox');

  await page.goto('/stats');
  const board = page.getByTestId('weekly-leaderboard');
  await expect(board.getByTestId('leaderboard-rank')).toBeVisible();
  await expect(board.locator('li[aria-current="true"]')).toContainText('Reading Fox');
  await board.getByRole('button', { name: 'View top 20' }).click();
  await expect(board.getByRole('button', { name: 'Only nearby readers' })).toBeVisible();
  await board.getByRole('button', { name: 'Hide my ranking' }).click();
  await expect(page.getByTestId('weekly-leaderboard-hidden')).toBeVisible();
  await page.getByRole('button', { name: 'Enable weekly leaderboard', exact: true }).click();
  await expect(board.getByTestId('leaderboard-rank')).toBeVisible();
  await board.getByRole('link', { name: 'Change your display name in Settings' }).click();
  await input.fill('');
  await profile.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(profile.getByRole('status')).toHaveText('Saved');
  await page.goto('/stats');
  await expect(board.locator('li[aria-current="true"]')).toContainText(alias!);
});

test('load and save failures provide recovery without replacing personal stats', async ({
  page,
}) => {
  let failed = true;
  await page.route('**/api/stats/leaderboard', (route) =>
    failed ? route.fulfill({ status: 503, json: { error: 'unavailable' } }) : route.continue(),
  );
  await page.goto('/stats');
  await expect(page.getByRole('alert')).toHaveText('Could not load the weekly leaderboard.');
  failed = false;
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(page.getByTestId('leaderboard-rank')).toBeVisible();
  await page.getByRole('button', { name: 'My stats', exact: true }).click();
  await expect(page.getByTestId('stats-top-cards')).toBeVisible();
  await page.goto('/settings');
  const profile = page.getByTestId('profile-name-settings');
  await profile.getByRole('textbox', { name: 'Display name' }).fill('Retry Fox');
  await page.route('**/api/profile', (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({ status: 500, json: { error: 'unavailable' } })
      : route.continue(),
  );
  await profile.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(profile.getByRole('alert')).toHaveText('Could not save your display name.');
  await expect(profile.getByRole('textbox')).toHaveValue('Retry Fox');
});

test.describe('iOS shared interface', () => {
  test.use({
    viewport: { width: 393, height: 852 },
    userAgent: 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 ReadfoxApp/1 ReadfoxOS/18',
  });

  test('shows rank before totals, expands in one tap, and opens the Account nickname editor', async ({
    page,
  }) => {
    await page.goto('/stats');
    const board = page.getByTestId('weekly-leaderboard');
    await expect(board.getByTestId('leaderboard-rank')).toBeInViewport();
    await expect(board.locator('ol')).toHaveCount(0);
    await expect(page.getByTestId('stats-top-cards')).toBeVisible();
    const top = await board.boundingBox();
    const cards = await page.getByTestId('stats-top-cards').boundingBox();
    expect(top!.y).toBeLessThan(cards!.y);
    await board.getByRole('button', { name: 'Expand', exact: true }).click();
    await expect(board.locator('li[aria-current="true"]')).toBeVisible();
    await board.getByRole('link', { name: 'Change your display name in Settings' }).click();
    await expect(page.getByTestId('profile-name-settings').getByRole('textbox')).toBeVisible();
    await expect(page.locator('details[open]')).toContainText('Account');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
});
