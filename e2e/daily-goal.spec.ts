import { test, expect, type Page } from '@playwright/test';
import { apiUrl } from './api';

interface Streak {
  streak: number;
  goal: { kind: string; target: number };
  goalProgress: number;
  goalMetToday: boolean;
}
const streakNow = async (page: Page) =>
  (await (await page.request.get(apiUrl('/api/stats/streak'))).json()) as Streak;
const savedGoal = (page: Page) => expect.poll(async () => (await streakNow(page)).goal);

test.describe('Daily goal and streak', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.request.delete(apiUrl('/api/settings/dailyGoal'));
  });
  test.afterEach(async ({ page }) => {
    await page.request.delete(apiUrl('/api/settings/dailyGoal'));
  });

  test('custom input, ticks and tab memory update the header and persist', async ({ page }) => {
    await page.goto('/');
    const badge = page.getByTestId('daily-goal-badge');
    await expect(badge).toBeVisible({ timeout: 15_000 });
    await badge.click();
    const editor = page.getByTestId('daily-goal-menu');
    const input = editor.getByTestId('daily-goal-input');
    await input.fill('500');
    await expect(badge).toHaveAccessibleName(/\/500/);
    expect((await streakNow(page)).goal).toEqual({ kind: 'minutes', target: 5 });
    await input.press('Enter');
    await savedGoal(page).toEqual({ kind: 'minutes', target: 500 });
    await expect(input).toBeEnabled();
    await editor.getByTestId('daily-goal-kind-reviews').click();
    await savedGoal(page).toEqual({ kind: 'reviews', target: 10 });
    await expect(input).toBeEnabled();
    await input.fill('1000');
    await input.press('Enter');
    await expect(input).toHaveValue('999');
    await savedGoal(page).toEqual({ kind: 'reviews', target: 999 });
    await expect(input).toBeEnabled();
    await editor.getByTestId('daily-goal-kind-minutes').click();
    await expect(input).toHaveValue('500');
    await savedGoal(page).toEqual({ kind: 'minutes', target: 500 });
    await expect(input).toBeEnabled();
    await editor.getByTestId('daily-goal-target-15').click();
    await savedGoal(page).toEqual({ kind: 'minutes', target: 15 });
  });

  test('dragging previews without writes and releasing commits once', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('daily-goal-badge').click();
    const slider = page.getByTestId('daily-goal-slider');
    const track = await slider.boundingBox();
    expect(track).not.toBeNull();
    let writes = 0;
    page.on('request', (request) => {
      if (request.method() === 'PUT' && request.url().endsWith('/api/settings/dailyGoal')) writes++;
    });
    const thumb = page.getByRole('slider');
    const box = await thumb.boundingBox();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();
    await page.mouse.move(track!.x + track!.width * 0.9, track!.y + track!.height / 2, {
      steps: 30,
    });
    expect(writes).toBe(0);
    await page.mouse.up();
    await expect.poll(() => writes).toBe(1);
    await expect(page.getByTestId('daily-goal-input')).toBeEnabled();
    await expect(page.getByTestId('daily-goal-input')).not.toHaveValue('5');
  });

  test('keyboard steps keep focus across saves and numeric edits do not swallow tick clicks', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByTestId('daily-goal-badge').click();
    const input = page.getByTestId('daily-goal-input');
    await input.fill('45');
    await page.getByTestId('daily-goal-target-15').click();
    await savedGoal(page).toEqual({ kind: 'minutes', target: 15 });
    const slider = page.getByRole('slider');
    await slider.focus();
    await page.keyboard.press('ArrowRight');
    await savedGoal(page).toEqual({ kind: 'minutes', target: 16 });
    await expect(slider).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await savedGoal(page).toEqual({ kind: 'minutes', target: 17 });
    await expect(slider).toBeFocused();
  });

  test('Tab from numeric input commits and dismissing a failed in-flight save keeps retry visible', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByTestId('daily-goal-badge').click();
    const input = page.getByTestId('daily-goal-input');
    await input.fill('45');
    await input.press('Tab');
    await savedGoal(page).toEqual({ kind: 'minutes', target: 45 });
    let writes = 0;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/api/settings/dailyGoal', async (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      writes++;
      await held;
      await route.fulfill({ status: 500, json: { error: 'failed' } });
    });
    await input.fill('60');
    await input.press('Enter');
    await expect.poll(() => writes).toBe(1);
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    release();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByTestId('daily-goal-menu')).toBeVisible();
    expect(writes).toBe(1);
  });

  test('settings opens the shared picker and a goal reached counts toward the streak', async ({
    page,
  }) => {
    await page.goto('/settings');
    await page.getByTestId('settings-daily-goal-edit').click();
    const editor = page.getByTestId('daily-goal-menu');
    const input = editor.getByTestId('daily-goal-input');
    await input.fill('1');
    await input.press('Enter');
    await savedGoal(page).toEqual({ kind: 'minutes', target: 1 });
    const { goalProgress } = await streakNow(page);
    if (goalProgress < 1)
      await page.request.put(apiUrl('/api/stats/today'), {
        data: { field: 'minutesRead', amount: 1 - goalProgress },
      });
    await page.goto('/');
    await expect(page.getByTestId('daily-goal-badge')).toHaveAttribute('data-goal-met', 'true', {
      timeout: 15_000,
    });
  });

  test('failed saves restore the old goal and offer retry', async ({ page }) => {
    let fail = true;
    await page.route('**/api/settings/dailyGoal', (route) =>
      route.request().method() === 'PUT' && fail
        ? route.fulfill({ status: 500, json: { error: 'failed' } })
        : route.continue(),
    );
    await page.goto('/');
    await page.getByTestId('daily-goal-badge').click();
    const input = page.getByTestId('daily-goal-input');
    await input.fill('45');
    await input.press('Enter');
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(input).toHaveValue('5');
    await savedGoal(page).toEqual({ kind: 'minutes', target: 5 });
    fail = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await savedGoal(page).toEqual({ kind: 'minutes', target: 45 });
    await expect(input).toHaveValue('45');
  });

  test.describe('on iPhone', () => {
    test.use({ userAgent: 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 ReadfoxApp/1' });
    test('uses the same flexible picker in the sheet and in settings', async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 667 });
      await page.goto('/');
      await page.getByTestId('daily-goal-badge').click();
      const editor = page.getByTestId('daily-goal-editor');
      await expect(editor).toBeVisible();
      await editor.getByTestId('daily-goal-kind-reviews').click();
      const input = editor.getByTestId('daily-goal-input');
      await expect(input).toBeEnabled();
      await input.fill('999');
      await input.press('Enter');
      await savedGoal(page).toEqual({ kind: 'reviews', target: 999 });
      await expect(input).toBeEnabled();
      await editor.getByRole('button', { name: 'Close', exact: true }).click();
      await page.goto('/settings#daily-goal');
      await page.getByTestId('settings-daily-goal-edit').click();
      await expect(editor.getByTestId('daily-goal-input')).toHaveValue('999');
    });
  });

  test('the goal setting rejects an unknown kind', async ({ page }) => {
    const response = await page.request.put(apiUrl('/api/settings/dailyGoal'), {
      data: { value: { kind: 'pages', target: 5 } },
    });
    expect(response.status()).toBe(400);
  });
});
