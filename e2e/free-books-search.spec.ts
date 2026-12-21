import { test, expect, type Page } from '@playwright/test';
import { apiUrl } from './api';
import { switchLanguage } from './language-helpers';

async function openEnglishFreeBooks(page: Page) {
  await switchLanguage(page, 'en', 'English');
  await page.getByTestId('free-books-btn').click();
  const booksTab = page.getByTestId('free-books-tab-books');
  if (await booksTab.count()) await booksTab.click();
  await expect(page.getByTestId('free-books-search')).toBeVisible();
}

async function openFilters(page: Page) {
  const toggle = page.getByTestId('free-books-filters-toggle');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(page.getByTestId('free-books-levels')).toBeVisible();
}

test.describe('Free books dialog search and sort', () => {
  test.beforeEach(async ({ page }) => {
    await page.request.put(apiUrl('/api/settings/nativeLanguage'), { data: { value: 'fr' } });
  });

  test.afterEach(async ({ page }) => {
    await page.request.delete(apiUrl('/api/settings/nativeLanguage'));
    await page.request.put(apiUrl('/api/settings/targetLanguage'), { data: { value: 'af' } });
  });

  test('search finds a book across levels and shows a message for no match', async ({ page }) => {
    await openEnglishFreeBooks(page);
    const list = page.getByTestId('free-books-list');

    await page.getByTestId('free-books-search').fill('Thoreau');
    await expect(list.getByTestId('free-book-walden')).toBeVisible();
    await expect(list.locator('[data-testid^="free-book-add-"]')).toHaveCount(1);
    await expect(page.getByTestId('free-books-levels')).toHaveCount(0);

    await page.getByTestId('free-books-search').fill('zzzz-no-such-book');
    await expect(page.getByTestId('free-books-no-match')).toBeVisible();
  });

  test('the category row narrows the list and works together with the level', async ({ page }) => {
    await openEnglishFreeBooks(page);
    const list = page.getByTestId('free-books-list');

    await expect(page.getByTestId('free-books-categories')).toHaveCount(0);
    await openFilters(page);
    await page.getByTestId('free-books-level-all').click();
    await page.getByTestId('free-books-category-philosophy').click();
    await expect(list.getByTestId('free-book-apology')).toBeVisible();
    await expect(list.getByTestId('free-book-emma')).toHaveCount(0);

    await page.getByTestId('free-books-level-B2').click();
    await expect(list.getByTestId('free-book-apology')).toBeVisible();
    await expect(list.getByTestId('free-book-phaedo')).toHaveCount(0);

    await page.getByTestId('free-books-category-all').click();
    await expect(list.getByTestId('free-book-emma')).toHaveCount(0);
    await page.getByTestId('free-books-level-C1').click();
    await expect(list.getByTestId('free-book-emma')).toBeVisible();
  });

  test('curated shelves hide with filters and search, and add books through the shared action', async ({
    page,
  }) => {
    await openEnglishFreeBooks(page);
    await openFilters(page);
    await page.getByTestId('free-books-level-all').click();
    const shelf = page.getByTestId('free-books-shelf-beginners');
    await expect(shelf).toBeVisible();
    await expect(page.getByTestId('free-books-discover')).toHaveAttribute('href', '/discover');
    await page.getByTestId('free-books-length-long').click();
    await expect(shelf).toHaveCount(0);
    await expect(page.getByTestId('free-books-length-long')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.getByTestId('free-books-length-all').click();
    await expect(shelf).toBeVisible();
    await page.getByTestId('free-books-search').fill('zzzz-no-such-book');
    await expect(shelf).toHaveCount(0);
    await expect(page.getByTestId('free-books-no-match')).toBeVisible();
    await page.getByTestId('free-books-search').fill('');
    const card = shelf.locator('button:enabled').first();
    const testId = await card.getAttribute('data-testid');
    const slug = testId!.replace('shelf-beginners-', '');
    await card.click();
    await expect(page.getByTestId(`free-book-add-${slug}`)).toBeDisabled();
    await expect(shelf.getByTestId(testId!)).toBeDisabled();
  });

  test('shortest first puts the shortest book of a level at the top', async ({ page }) => {
    await openEnglishFreeBooks(page);
    await openFilters(page);
    await page.getByTestId('free-books-level-C2').click();
    await page.getByTestId('free-books-sort').selectOption('short');

    const group = page.getByTestId('free-books-group-C2');
    const sizes = await group
      .locator('li p.mt-1.text-xs')
      .evaluateAll((nodes) =>
        nodes.map((node) => Number((node.textContent ?? '').split(' ')[0].replace(/\D/g, ''))),
      );
    expect(sizes.length).toBeGreaterThan(1);
    expect(sizes).toEqual([...sizes].sort((a, b) => a - b));
  });
});
