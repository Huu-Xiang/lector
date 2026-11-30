import { expect, test } from '@playwright/test';
import { apiUrl } from './api';

test.use({ viewport: { width: 393, height: 852 } });

test.beforeEach(async ({ page }) => {
  await page.request.put(apiUrl('/api/settings/targetLanguage'), { data: { value: 'en' } });
  await page.request.put(apiUrl('/api/settings/nativeLanguage'), { data: { value: 'fr' } });
  await page.addInitScript(() => localStorage.setItem('lector-target-language', 'en'));
  await page.route('**/api/reading-feed/describe', (route) =>
    route.fulfill({ json: { descriptions: {} } }),
  );
});

test.afterEach(async ({ page }) => {
  await page.request.delete(apiUrl('/api/collections/library-en-walden'));
  await page.request.put(apiUrl('/api/settings/targetLanguage'), { data: { value: 'af' } });
  await page.request.delete(apiUrl('/api/settings/nativeLanguage'));
});

test('mobile Library opens Discover and claims a searched book in one tap', async ({ page }) => {
  await page.request.delete(apiUrl('/api/collections/library-en-walden'));
  await page.route('**/api/reading-feed?*', (route) => route.fulfill({ json: { articles: [] } }));
  await page.goto('/');
  await expect(page.getByTestId('free-books-btn')).toBeHidden();
  await expect(page.getByTestId('home-recommend')).toHaveCount(0);
  await expect(page.locator('.page-header h1')).not.toBeInViewport();
  await expect(page.getByTestId('library-search-input')).toBeHidden();
  await page.getByTestId('library-search-toggle').click();
  await expect(page.getByTestId('library-search-input')).toBeFocused();
  await page
    .locator('.native-bottom-nav')
    .getByRole('link', { name: 'Discover', exact: true })
    .click();
  await expect(page).toHaveURL('/discover');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('reading-feed-empty')).toBeVisible();
  await page.getByTestId('free-books-search').fill('Thoreau');
  await expect(page.getByTestId('free-book-walden')).toBeVisible();
  await page.getByTestId('free-book-add-walden').click();
  await expect(page.getByTestId('free-book-add-walden')).toHaveText('Added');
  await expect(page.getByTestId('free-book-add-walden')).toBeDisabled();
  await page.getByTestId('free-books-search').fill('zzzz-no-such-book');
  await expect(page.getByTestId('free-books-no-match')).toBeVisible();
  await page.getByTestId('free-books-search').fill('');
  await page.getByTestId('free-books-category-philosophy').click();
  await expect(page.getByTestId('free-book-emma')).toHaveCount(0);
  await page
    .locator('.native-bottom-nav')
    .getByRole('link', { name: 'Library', exact: true })
    .click();
  const grid = page.getByTestId('mobile-library-grid');
  await expect(grid.getByTestId('collection-card').filter({ hasText: 'Walden' })).toBeVisible();
  await expect(grid).toHaveCSS('grid-template-columns', /^(\d+(\.\d+)?px ){2}\d+(\.\d+)?px$/);
  await expect(grid.locator('.library-cover-card svg')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'tmp/discover-library-mobile.png', fullPage: true });
  await page.goto('/discover');
  await page.screenshot({ path: 'tmp/discover-mobile.png', fullPage: true });
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await page.screenshot({ path: 'tmp/discover-mobile-dark.png', fullPage: true });
});

test('empty mobile Library has a quiet Discover link', async ({ page }) => {
  await page.route('**/api/collections?*', (route) => route.fulfill({ json: [] }));
  await page.goto('/');
  await expect(page.getByTestId('library-empty-discover')).toHaveAttribute('href', '/discover');
  await expect(page.getByTestId('home-recommend')).toHaveCount(0);
  await page.getByTestId('library-empty-discover').click();
  await expect(page).toHaveURL('/discover');
});

test('Discover reports feed and catalog failures', async ({ page }) => {
  await page.route('**/api/reading-feed?*', (route) =>
    route.fulfill({ status: 503, json: { error: 'Unavailable' } }),
  );
  await page.route('**/api/library/catalog?*', (route) =>
    route.fulfill({ status: 503, json: { error: 'Unavailable' } }),
  );
  await page.goto('/discover');
  await expect(page.getByTestId('reading-feed-list')).toContainText('Could not');
  await expect(page.getByTestId('free-books-list')).toContainText('Could not');
});

test('a failed book claim remains available for retry', async ({ page }) => {
  await page.request.delete(apiUrl('/api/collections/library-en-walden'));
  let attempts = 0;
  await page.route('**/api/library/add', (route) => {
    attempts++;
    return attempts === 1
      ? route.fulfill({ status: 503, json: { error: 'Unavailable' } })
      : route.continue();
  });
  await page.goto('/discover');
  await page.getByTestId('free-books-search').fill('Thoreau');
  const add = page.getByTestId('free-book-add-walden');
  const failed = page.waitForResponse(
    (response) => response.url().endsWith('/api/library/add') && response.status() === 503,
  );
  await add.click();
  await failed;
  await expect(add).toBeEnabled();
  await add.click();
  await expect(add).toHaveText('Added');
  await expect(add).toBeDisabled();
  expect(attempts).toBe(2);
});

test('desktop keeps Library actions and can open the inline catalog', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await expect(page.getByTestId('free-books-btn')).toBeVisible();
  await expect(page.getByTestId('new-group-btn')).toBeVisible();
  await expect(page.getByTestId('library-search-input')).toBeVisible();
  await page.getByTestId('free-books-btn').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('aside').getByRole('link', { name: 'Discover', exact: true }).click();
  await expect(page.getByTestId('free-books-search')).toBeVisible();
  await page.screenshot({ path: 'tmp/discover-desktop.png', fullPage: true });
});
