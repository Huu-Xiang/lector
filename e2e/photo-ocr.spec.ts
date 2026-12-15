import { test, expect } from '@playwright/test';
import { apiUrl } from './api';
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN1sAAAAASUVORK5CYII=',
  'base64',
);
const file = { name: 'page.png', mimeType: 'image/png', buffer: png };

for (const viewport of [
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`photo OCR review, private save, original pages and figure zoom at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    let calls = 0;
    let collectionId: string | undefined;
    await page.route('**/api/import/photo-ocr', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      calls++;
      const body = route.request().postDataJSON();
      expect(body.imageDataUrl).toMatch(/^data:image\/jpeg;base64,/);
      expect(body.mode).toBe('faithful');
      await route.fulfill({
        json: {
          title: 'Photo OCR journey',
          markdown: 'progris riport [?]\n\n[[FIGURE:fig1]]',
          figures: [{ id: 'fig1', caption: 'Figure 1', box_2d: [100, 100, 900, 900] }],
        },
      });
    });
    try {
      await page.goto('/');
      await page.getByTestId('library-import').click();
      await page.getByTestId('import-photo').click();
      await page.getByTestId('photo-upload').setInputFiles([file, { ...file, name: 'page2.png' }]);
      await expect(page.getByTestId('photo-markdown')).toBeVisible({ timeout: 30000 });
      await expect(page.getByTestId('photo-markdown')).toHaveValue(/progris riport/);
      await expect(page.getByTestId('photo-markdown')).toHaveValue(
        /!\[Figure 1\]\(\/api\/import\/photo-assets\//,
      );
      await expect(page.locator('mark').first()).toHaveText('[?]');
      expect(calls).toBe(2);
      await page.getByTestId('photo-title').fill('Edited photo title');
      await page.getByTestId('photo-save').click();
      await expect(page).toHaveURL(/\/read\//, { timeout: 30000 });
      const lessonId = page.url().split('/').pop();
      const lesson = await (await page.request.get(apiUrl(`/api/lessons/${lessonId}`))).json();
      collectionId = lesson.collectionId;
      expect(lesson.title).toBe('Edited photo title');
      const meta = JSON.parse(lesson.sourceMeta);
      expect(meta.originalPages).toHaveLength(2);
      const photo = await page.request.get(apiUrl(meta.originalPages[0].url));
      expect(photo.status()).toBe(200);
      expect(photo.headers()['cache-control']).toContain('private');
      await page.getByTestId('original-page-button').click();
      const lightbox = page.getByTestId('photo-lightbox');
      await expect(lightbox).toBeVisible();
      await lightbox.getByRole('combobox').selectOption('1');
      await lightbox.getByRole('button', { name: 'Zoom', exact: true }).click();
      await expect(lightbox.getByRole('button', { name: 'Fit to screen' })).toBeVisible();
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Zoom figure' }).first().click();
      await expect(lightbox).toBeVisible();
    } finally {
      if (collectionId) await page.request.delete(apiUrl(`/api/collections/${collectionId}`));
    }
  });
}

test('photo OCR upgrade card, batch boundary, provider error and daily cap', async ({ page }) => {
  let allowed = false;
  let providerCode = 'OCR_FAILED';
  await page.route('**/api/import/photo-ocr', async (route) => {
    if (route.request().method() === 'GET')
      return route.fulfill({ json: { allowed, dailyPageCap: 50 } });
    return route.fulfill({
      status: providerCode === 'OCR_DAILY_LIMIT' ? 429 : 502,
      json: { code: providerCode },
    });
  });
  await page.goto('/');
  await page.getByTestId('library-import').click();
  await page.getByTestId('import-photo').click();
  await expect(page.getByRole('link', { name: 'View plans' })).toHaveAttribute('href', '/pricing');
  await expect(page.getByTestId('photo-upload')).toHaveCount(0);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  allowed = true;
  await page.getByTestId('library-import').click();
  await page.getByTestId('import-photo').click();
  await page
    .getByTestId('photo-upload')
    .setInputFiles(Array.from({ length: 11 }, (_, i) => ({ ...file, name: `p${i}.png` })));
  await expect(page.getByRole('alert')).toContainText('between 1 and 10');
  await page.getByTestId('photo-upload').setInputFiles(file);
  await expect(page.getByRole('alert')).toContainText('Photo recognition failed');
  providerCode = 'OCR_DAILY_LIMIT';
  await page.getByTestId('photo-upload').setInputFiles(file);
  await expect(page.getByRole('alert')).toContainText('Daily page limit reached');
  await expect(page.getByTestId('photo-save')).toHaveCount(0);
});
