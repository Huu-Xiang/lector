import { expect, test } from '@playwright/test';
import { apiUrl } from './api';

test('search combines books and passages and opens either result', async ({ page }) => {
  await page.route('**/api/library/catalog?*', (route) =>
    route.fulfill({
      json: {
        books: [
          {
            slug: 'test-pick',
            title: 'A pick',
            author: 'Writer',
            level: 'B1',
            wordCount: 100,
            titles: {},
            blurbs: {},
            added: false,
          },
        ],
      },
    }),
  );
  const created = await page.request.post(apiUrl('/api/collections'), {
    data: { title: 'Quasar Library', author: 'Aster Author', language: 'af' },
  });
  expect(created.ok()).toBeTruthy();
  const { id } = await created.json();
  try {
    const added = await page.request.post(apiUrl(`/api/collections/${id}/lessons`), {
      data: { title: 'Chapter', textContent: 'Quasar shines brightly. Nebulous skies.' },
    });
    expect(added.ok()).toBeTruthy();
    const lessons = await (await page.request.get(apiUrl(`/api/collections/${id}/lessons`))).json();
    await page.goto('/');
    const input = page.getByTestId('library-search-input');
    const toggle = page.getByTestId('home-recommend-toggle');
    await expect(toggle).toBeVisible();
    const searchBox = (await input.boundingBox())!;
    const toggleBox = (await toggle.boundingBox())!;
    expect(Math.abs(searchBox.y - toggleBox.y)).toBeLessThan(3);
    await input.fill('Aster');
    await expect(page.getByTestId('library-search-book')).toContainText('Quasar Library');
    await expect(page.getByTestId('library-search-loading')).toHaveCount(0);
    await expect(page.getByTestId('library-search-empty')).toHaveCount(0);
    await input.fill('Nebulous');
    await expect(page.getByTestId('library-search-hit')).toHaveCount(1);
    await expect(page.getByTestId('library-search-book')).toHaveCount(0);
    await input.fill('Quasar');
    await expect(page.getByTestId('library-search-hit')).toHaveCount(1);
    await expect(page.getByTestId('library-search-book')).toHaveCount(1);
    await expect(page.getByTestId('library-search-results')).toContainText(/Books[\s\S]*Passages/);
    await page.getByTestId('library-search-hit').click();
    await expect(page).toHaveURL(new RegExp(`/read/${lessons[0].id}`));
    await page.goto('/');
    await input.fill('Aster');
    await page.getByTestId('library-search-book').click();
    await expect(page).toHaveURL(new RegExp(`/read/${lessons[0].id}`));
    await page.goto('/');
    await input.fill('nothing-matches-this');
    await expect(page.getByTestId('library-search-empty')).toBeVisible();
    await input.press('Escape');
    await expect(input).toHaveValue('');
  } finally {
    await page.request.delete(apiUrl(`/api/collections/${id}`));
  }
});
