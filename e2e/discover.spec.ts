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

test('mobile Library opens Discover and adds a book from its details', async ({ page }) => {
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
  await expect(page.locator('main h1')).toHaveCount(0);
  await page.getByTestId('free-books-search').fill('Thoreau');
  await expect(page.getByTestId('free-book-walden')).toBeVisible();
  await page.getByTestId('free-book-walden').getByRole('button').click();
  await page.getByTestId('free-book-add-walden').click();
  await expect(page.getByTestId('free-book-add-walden')).toHaveText('Added');
  await expect(page.getByTestId('free-book-add-walden')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('free-book-walden').getByRole('button')).toBeFocused();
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
  await expect(page.getByTestId('free-books-list')).toContainText('Could not');
  await page.getByTestId('discover-tab-articles').click();
  await expect(page.getByTestId('reading-feed-list')).toContainText('Could not');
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
  await page.getByTestId('free-book-walden').getByRole('button').click();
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

test('compact covers fit four books and filters intersect', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/discover');
  const cards = page.locator('[data-testid^="free-book-"]').filter({ has: page.locator('button') });
  await expect(cards.nth(3)).toBeVisible();
  const cover = cards.first().locator('button > span').first();
  const size = (await cover.boundingBox())!;
  expect(size.width).toBeCloseTo(140, 0);
  expect(size.width / size.height).toBeCloseTo(3 / 4, 2);
  const fourth = (await cards.nth(3).boundingBox())!;
  const nav = (await page.locator('.native-bottom-nav').boundingBox())!;
  expect(fourth.y + fourth.height).toBeLessThan(nav.y);
  await page.getByTestId('free-books-search').fill('Thoreau');
  await page.getByTestId('discover-level').selectOption('A1');
  await expect(page.getByTestId('free-books-no-match')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
  await expect(page.getByTestId('free-book-walden')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('all articles deduplicate topics, filter descriptions and open attributed details', async ({
  page,
}) => {
  const make = (id: string, title: string, publishedAt: string, level = 'B1') => ({
    id,
    title,
    publishedAt,
    level,
    source: 'Global Voices',
    author: 'Writer',
    url: 'https://example.org/article',
    license: 'CC BY 3.0',
    licenseUrl: 'https://example.org/license',
    wordCount: 400,
  });
  const latest = make('latest', 'A new story', '2026-12-01T10:00:00Z');
  const older = make('older', 'An old story', '2026-11-30T10:00:00Z', 'A1');
  await page.route('**/api/reading-feed?*', (route) =>
    route.fulfill({
      json: {
        articles:
          new URL(route.request().url()).searchParams.get('interest') === 'news'
            ? [older, latest]
            : [latest],
      },
    }),
  );
  await page.route('**/api/reading-feed/describe', (route) =>
    route.fulfill({
      json: {
        descriptions: { latest: { title: 'Une histoire', summary: 'A translated summary' } },
      },
    }),
  );
  await page.route('**/api/reading-feed/add', (route) =>
    route.fulfill({ json: { collectionId: 'article-test' } }),
  );
  await page.goto('/discover');
  await page.getByTestId('discover-tab-articles').click();
  const articles = page.locator('[data-testid^="reading-feed-article-"]');
  await expect(articles).toHaveCount(2);
  await expect(articles.first()).toHaveAttribute('data-testid', 'reading-feed-article-latest');
  await expect(articles.first()).toContainText('Une histoire');
  await expect(articles.first().locator('img')).toHaveCount(0);
  await page.getByTestId('free-books-search').fill(' translated ');
  await expect(articles).toHaveCount(1);
  await page.getByTestId('discover-level').selectOption('A1');
  await expect(page.getByTestId('reading-feed-empty')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
  await page.getByTestId('discover-topic-travel').click();
  await expect(articles).toHaveCount(1);
  await articles.first().getByRole('button').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('link', { name: 'Global Voices' })).toHaveAttribute(
    'href',
    'https://example.org/article',
  );
  await expect(dialog.getByRole('link', { name: 'CC BY 3.0' })).toHaveAttribute(
    'href',
    'https://example.org/license',
  );
  await page.getByTestId('reading-feed-add-latest').click();
  await expect(page.getByTestId('reading-feed-add-latest')).toHaveText('Added');
  await page.keyboard.press('Escape');
  await expect(articles.first().getByRole('button')).toBeFocused();
  await page.screenshot({ path: 'tmp/discover-articles-mobile.png', fullPage: true });
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await page.screenshot({ path: 'tmp/discover-articles-dark.png', fullPage: true });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.screenshot({ path: 'tmp/discover-articles-desktop.png', fullPage: true });
});

test('partial topic failure is visible alongside successful articles and can be retried', async ({
  page,
}) => {
  let fail = true;
  await page.route('**/api/reading-feed?*', (route) => {
    if (fail && new URL(route.request().url()).searchParams.get('interest') === 'science')
      return route.fulfill({ status: 503, json: { error: 'Unavailable' } });
    return route.fulfill({
      json: {
        articles: [
          {
            id: 'one',
            title: 'Available story',
            source: 'Wikivoyage',
            author: null,
            level: 'A2',
            wordCount: 200,
            publishedAt: '2026-12-01',
            url: 'https://example.org',
            license: 'CC BY-SA',
            licenseUrl: 'https://example.org/license',
          },
        ],
      },
    });
  });
  await page.goto('/discover');
  await page.getByTestId('discover-tab-articles').click();
  await expect(page.getByRole('alert')).toContainText('Could not');
  await expect(page.getByTestId('reading-feed-article-one')).toBeVisible();
  fail = false;
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('unsupported languages keep the books view without daily articles', async ({ page }) => {
  await page.request.put(apiUrl('/api/settings/targetLanguage'), { data: { value: 'af' } });
  await page.addInitScript(() => localStorage.setItem('lector-target-language', 'af'));
  await page.goto('/discover');
  await expect(page.getByTestId('discover-tab-books')).toBeVisible();
  await expect(page.getByTestId('discover-tab-articles')).toHaveCount(0);
});

test.describe('native Discover appearance', () => {
  test.use({ userAgent: 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 ReadfoxApp/1' });

  for (const dark of [false, true]) {
    test(`uses one search pill and text-only selections in ${dark ? 'dark' : 'light'} mode`, async ({
      page,
    }) => {
      await page.goto('/discover');
      await expect(page.locator('html')).toHaveAttribute('data-native-app');
      await page.evaluate(
        (isDark) => document.documentElement.classList.toggle('dark', isDark),
        dark,
      );
      await expect(page.locator('.discover-page')).toHaveCSS(
        'background-color',
        dark ? 'rgb(23, 20, 15)' : 'rgb(243, 238, 227)',
      );
      expect(
        await page
          .locator('.discover-page')
          .evaluate((element) => getComputedStyle(element).getPropertyValue('--card').trim()),
      ).toBe(dark ? '#211d16' : '#fffdf7');
      const tab = page.getByTestId('discover-tab-books');
      const filter = page.getByTestId('free-books-category-all');
      for (const control of [tab, filter]) {
        await expect(control).toHaveAttribute('aria-pressed', 'true');
        await expect(control).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        const box = (await control.boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.width).toBeGreaterThanOrEqual(44);
      }
      await expect(tab).toHaveCSS('border-bottom-width', '2px');
      await expect(filter).toHaveCSS('color', dark ? 'rgb(84, 171, 146)' : 'rgb(40, 120, 102)');
      await expect(page.getByTestId('free-books-search')).toHaveCSS(
        'background-color',
        'rgba(0, 0, 0, 0)',
      );
      await page.keyboard.press('Tab');
      await tab.focus();
      await expect(tab).toHaveCSS('outline-style', 'solid');
    });
  }
});

test('Chinese articles paginate and describe only visible pages, resetting each filter', async ({
  page,
}) => {
  await page.request.put(apiUrl('/api/settings/targetLanguage'), { data: { value: 'zh' } });
  await page.addInitScript(() => localStorage.setItem('lector-target-language', 'zh'));
  const articles = Array.from({ length: 60 }, (_, index) => ({
    id: `pagination-${String(index).padStart(2, '0')}`,
    title: `Story ${index}`,
    source: 'Wikivoyage',
    author: null,
    url: 'https://example.org/article',
    license: 'CC BY-SA',
    licenseUrl: 'https://example.org/license',
    wordCount: 400,
    level: 'B1',
    publishedAt: '2026-12-01',
  }));
  const requested: string[] = [];
  await page.route('**/api/reading-feed?*', (route) => {
    const topic = new URL(route.request().url()).searchParams.get('interest');
    return route.fulfill({
      json: {
        articles:
          topic === 'news' ? articles.slice(0, 30) : topic === 'travel' ? articles.slice(30) : [],
      },
    });
  });
  await page.route('**/api/reading-feed/describe', (route) => {
    const { ids } = route.request().postDataJSON() as { ids: string[] };
    requested.push(...ids);
    return route.fulfill({
      json: {
        descriptions: Object.fromEntries(
          ids.map((id) => [id, { title: `Story ${id}`, summary: 'Summary' }]),
        ),
      },
    });
  });
  await page.goto('/discover');
  await page.getByTestId('discover-tab-articles').click();
  const cards = page.locator('[data-testid^="reading-feed-article-"]');
  const more = page.getByTestId('discover-load-more');
  await expect(cards).toHaveCount(24);
  await expect.poll(() => requested.length).toBe(24);
  expect(requested).toEqual(articles.slice(0, 24).map((a) => a.id));
  await expect(page.getByTestId('discover-topic-science')).toHaveCount(0);
  await more.click();
  await expect(cards).toHaveCount(48);
  await expect.poll(() => requested.length).toBe(48);
  expect(requested).toEqual(articles.slice(0, 48).map((a) => a.id));
  await more.click();
  await expect(cards).toHaveCount(60);
  await expect.poll(() => requested.length).toBe(60);
  await expect(more).toHaveCount(0);
  await page.getByTestId('free-books-search').fill('Story');
  await expect(cards).toHaveCount(24);
  await more.click();
  await expect(cards).toHaveCount(48);
  await page.getByTestId('free-books-search').fill('');
  await expect(cards).toHaveCount(24);
  await more.click();
  await page.getByTestId('discover-level').selectOption('B1');
  await expect(cards).toHaveCount(24);
  await more.click();
  await page.getByTestId('discover-topic-news').click();
  await expect(cards).toHaveCount(24);
  await more.click();
  await expect(cards).toHaveCount(30);
  await expect(more).toHaveCount(0);
  await page.getByTestId('discover-topic-all').click();
  await expect(cards).toHaveCount(24);
  await page.getByTestId('free-books-search').fill('no-matching-article');
  await expect(cards).toHaveCount(0);
  await expect(page.getByTestId('reading-feed-empty')).toBeVisible();
  await expect(more).toHaveCount(0);
  expect(requested).toHaveLength(60);
});

test('Spanish Discover shows all three topics and attributed article details', async ({ page }) => {
  await page.request.put(apiUrl('/api/settings/targetLanguage'), { data: { value: 'es' } });
  await page.addInitScript(() => localStorage.setItem('lector-target-language', 'es'));
  const topics = ['news', 'travel', 'science'];
  await page.route('**/api/reading-feed?*', (route) => {
    const topic = new URL(route.request().url()).searchParams.get('interest')!;
    return route.fulfill({
      json: {
        articles: [
          {
            id: `spanish-${topic}`,
            title: `El río: ${topic}`,
            source:
              topic === 'science' ? 'Vikidia' : topic === 'travel' ? 'Wikivoyage' : 'Global Voices',
            author: null,
            url: 'https://es.vikidia.org/wiki/Río',
            license: 'CC BY-SA 3.0',
            licenseUrl: 'https://creativecommons.org/licenses/by-sa/3.0/',
            wordCount: 300,
            level: 'B1',
            publishedAt: '2026-12-07',
          },
        ],
      },
    });
  });
  await page.goto('/discover');
  await page.getByTestId('discover-tab-articles').click();
  await expect(page.locator('[data-testid^="reading-feed-article-"]')).toHaveCount(3);
  for (const topic of topics)
    await expect(page.getByTestId(`discover-topic-${topic}`)).toBeVisible();
  await page.getByTestId('discover-topic-science').click();
  const story = page.getByTestId('reading-feed-article-spanish-science');
  await expect(page.locator('[data-testid^="reading-feed-article-"]')).toHaveCount(1);
  await expect(story).toContainText('El río');
  await story.getByRole('button').click();
  await expect(page.getByRole('dialog').getByRole('link', { name: 'Vikidia' })).toHaveAttribute(
    'href',
    'https://es.vikidia.org/wiki/Río',
  );
  await page.keyboard.press('Escape');
  await page.getByTestId('free-books-search').fill('missing-spanish-story');
  await expect(page.getByTestId('reading-feed-empty')).toBeVisible();
});
