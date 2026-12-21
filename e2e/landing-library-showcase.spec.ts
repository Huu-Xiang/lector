import { expect, test } from '@playwright/test';
import { publicLibraryCounts } from '../src/lib/public-books';

test('shows live library counts and opens a language catalog', async ({ page }) => {
  await page.goto('/landing');
  const showcase = page.getByTestId('landing-library-showcase');
  const counts = publicLibraryCounts();
  await expect(showcase.getByRole('heading')).toContainText(
    String(counts.reduce((total, { count }) => total + count, 0)),
  );
  const links = showcase.locator('li a');
  await expect(links).toHaveCount(counts.length);
  for (const [index, { language, count }] of counts.entries()) {
    await expect(links.nth(index)).toHaveAttribute('href', `/books/${language}`);
    await expect(links.nth(index)).toContainText(String(count));
  }
  await links.first().click();
  await expect(page).toHaveURL(new RegExp(`/books/${counts[0].language}$`));
});

test('keeps the showcase readable on a narrow screen and links updates to all books', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/landing');
  const showcase = page.getByTestId('landing-library-showcase');
  const bounds = await showcase.boundingBox();
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(375);
  await showcase.locator('a[href="/books"]').click();
  await expect(page).toHaveURL(/\/books$/);
});
