import { test, expect } from '@playwright/test';
import { apiUrl } from './api';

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
