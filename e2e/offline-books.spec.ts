import { test, expect } from '@playwright/test';
import { apiUrl } from './api';

test('automatically downloads an import across client navigation and clears the cover bar', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let collectionId: string | undefined;
  await page.route('**/api/lessons/*', async (route) => {
    if (route.request().method() === 'GET') await gate;
    await route.continue();
  });
  try {
    await page.goto('/');
    await page.getByTestId('library-import').click();
    await page.getByRole('button', { name: 'Paste Text', exact: true }).click();
    await page.locator('#paste-title').fill('Queued offline article');
    await page
      .locator('#paste-content')
      .fill('Text that stays available after leaving the library.');
    await page.getByRole('button', { name: 'Save to Library' }).click();
    const card = page.getByTestId('collection-card').filter({ hasText: 'Queued offline article' });
    const bar = card.getByTestId('book-download-progress');
    await expect(bar).toBeVisible();
    await expect(bar).toHaveAttribute('aria-valuenow', '0');
    await expect(bar).toHaveCSS('height', '2.5px');
    await page.screenshot({ path: 'tmp/offline-queue-desktop.png' });
    const response = await page.request.get(apiUrl('/api/collections?language=af'));
    collectionId = ((await response.json()) as { id: string; title: string }[]).find(
      (item) => item.title === 'Queued offline article',
    )!.id;
    await page
      .locator(`[data-testid="collection-details"][href="/collection/${collectionId}"]`)
      .click();
    await expect(page.getByTestId('book-download')).toContainText('Downloading');
    await expect(page.getByTestId('book-download')).toBeDisabled();
    await page.locator('a[href="/"]').first().click();
    await expect(bar).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: 'tmp/offline-queue-mobile.png' });
    release();
    await expect(bar).toHaveAttribute('aria-valuenow', '100');
    await expect(bar).toHaveCount(0);
    await page
      .locator(`[data-testid="collection-details"][href="/collection/${collectionId}"]`)
      .click();
    await expect(page.getByTestId('book-download')).toHaveText('Downloaded · Remove cache');
    await page.getByTestId('book-download').click();
    await expect(page.getByTestId('book-download')).toHaveText('Download offline');
  } finally {
    release();
    if (collectionId) await page.request.delete(apiUrl(`/api/collections/${collectionId}`));
  }
});

test('Data Saver skips automatic imports and manual download remains available', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'connection', {
      value: { saveData: true },
      configurable: true,
    });
  });
  await page.goto('/');
  await page.getByTestId('library-import').click();
  await page.getByRole('button', { name: 'Paste Text', exact: true }).click();
  await page.locator('#paste-title').fill('Data Saver article');
  await page
    .locator('#paste-content')
    .fill('This article should need an explicit offline download.');
  await page.getByRole('button', { name: 'Save to Library' }).click();
  const card = page.getByTestId('collection-card').filter({ hasText: 'Data Saver article' });
  await expect(card).toBeVisible();
  await expect(card.getByTestId('book-download-progress')).toHaveCount(0);
  const response = await page.request.get(apiUrl('/api/collections?language=af'));
  const id = ((await response.json()) as { id: string; title: string }[]).find(
    (item) => item.title === 'Data Saver article',
  )!.id;
  try {
    await page.locator(`[data-testid="collection-details"][href="/collection/${id}"]`).click();
    const control = page.getByTestId('book-download');
    await expect(control).toHaveText('Download offline');
    await control.click();
    await expect(control).toHaveText('Downloaded · Remove cache');
  } finally {
    await page.request.delete(apiUrl(`/api/collections/${id}`));
  }
});

for (const width of [390, 1280]) {
  test(`downloads all chapters, reads cached images and removes the book at width ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const created = await page.request.post(apiUrl('/api/collections'), {
      data: { title: `Test offline ${width}`, language: 'af' },
    });
    const { id } = await created.json();
    const chapters: string[] = [];
    try {
      for (let index = 0; index < 7; index++) {
        const response = await page.request.post(apiUrl(`/api/collections/${id}/lessons`), {
          data: {
            title: `Chapter ${index}`,
            textContent: `Offline chapter ${index} has enough text to read.\n\n![Fox](/logo.png)`,
          },
        });
        chapters.push((await response.json()).id);
      }
      await page.goto(`/collection/${id}`);
      const control = page.getByTestId('book-download');
      await expect(control).toHaveText('Download offline');
      await control.click();
      await expect(control).toHaveText('Downloaded · Remove cache');
      const saved = await page.evaluate(async () => {
        const db = await new Promise<IDBDatabase>((resolve) => {
          const request = indexedDB.open('readfox-offline', 2);
          request.onsuccess = () => resolve(request.result);
        });
        const records = await new Promise<unknown[]>((resolve) => {
          const request = db.transaction('books').objectStore('books').getAll();
          request.onsuccess = () => resolve(request.result);
        });
        db.close();
        return records as { lessons: unknown[]; assets: string[] }[];
      });
      expect(saved).toHaveLength(1);
      expect(saved[0].lessons).toHaveLength(7);
      expect(saved[0].assets.some((asset) => asset.endsWith('/logo.png'))).toBe(true);
      // Keep the app shell reachable while proving every API read has an offline fallback.
      await page.route('**/api/**', (route) => route.abort('internetdisconnected'));
      await page.goto(`/read/${chapters[0]}`);
      await expect(page.getByText('Offline chapter 0 has enough text to read.')).toBeVisible();
      await expect(page.getByAltText('Fox')).toHaveAttribute('src', /^blob:/);
      await page.unroute('**/api/**');
      await page.goto(`/collection/${id}`);
      await expect(control).toHaveText('Downloaded · Remove cache');
      await control.click();
      await expect(control).toHaveText('Download offline');
      expect(
        await page.evaluate(async () =>
          (await caches.keys()).filter((key) => key.startsWith('readfox-book-')),
        ),
      ).toEqual([]);
    } finally {
      await page.request.delete(apiUrl(`/api/collections/${id}`));
    }
  });
}

test('empty books cannot download and a failed chapter does not mark a book complete', async ({
  page,
}) => {
  const response = await page.request.post(apiUrl('/api/collections'), {
    data: { title: 'Test offline failure', language: 'af' },
  });
  const { id } = await response.json();
  try {
    await page.goto(`/collection/${id}`);
    await expect(page.getByTestId('book-download')).toBeDisabled();
    const chapter = await page.request.post(apiUrl(`/api/collections/${id}/lessons`), {
      data: { title: 'Unavailable', textContent: 'Chapter text.' },
    });
    const { id: lessonId } = await chapter.json();
    await page.reload();
    const control = page.getByTestId('book-download');
    await expect(control).toBeEnabled();
    await page.route(`**/api/lessons/${lessonId}*`, (route) =>
      route.fulfill({ status: 503, json: { error: 'Unavailable' } }),
    );
    await control.click();
    await expect(
      page.getByText('Could not update the offline book. Please try again.'),
    ).toBeVisible();
    await expect(control).toHaveText('Download offline');
    expect(
      await page.evaluate(async () =>
        (await caches.keys()).filter((key) => key.startsWith('readfox-book-')),
      ),
    ).toEqual([]);
  } finally {
    await page.request.delete(apiUrl(`/api/collections/${id}`));
  }
});
