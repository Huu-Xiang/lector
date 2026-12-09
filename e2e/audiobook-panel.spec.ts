import { test, expect } from '@playwright/test';
import { apiUrl } from './api';

test('generates, polls and plays chapters, handles free limit and cancellation', async ({
  page,
  request,
}) => {
  const collection = await request.post(apiUrl('/api/collections'), {
    data: { title: 'Audiobook test', language: 'af' },
  });
  const { id } = await collection.json();
  const lesson = await request.post(apiUrl(`/api/collections/${id}/lessons`), {
    data: { title: 'Chapter one', textContent: 'Hello world', language: 'af' },
  });
  expect(lesson.ok()).toBeTruthy();
  let state = 'empty';
  let polls = 0;
  await page.route(`**/api/collections/${id}/audiobook`, async (route) => {
    const method = route.request().method();
    if (method === 'POST') {
      expect(route.request().postDataJSON().voiceGender).toBe('male');
      if (state === 'limit')
        return route.fulfill({ status: 409, json: { code: 'FREE_AUDIOBOOK_LIMIT' } });
      state = 'queued';
    }
    if (method === 'DELETE') state = 'cancelled';
    if (method === 'GET' && state === 'queued' && ++polls > 1) state = 'processing';
    const job =
      state === 'empty' || state === 'limit'
        ? null
        : {
            status: state,
            voiceGender: 'male',
            totalChapters: 2,
            completedChapters: state === 'processing' ? 1 : 0,
          };
    return route.fulfill({
      json: {
        job,
        queuePosition: state === 'queued' ? 3 : null,
        isVip: false,
        vipFastLaneAvailable: true,
        readyChapters: state === 'processing' ? 1 : 0,
      },
    });
  });
  await page.route(`**/api/collections/${id}/lessons?**`, async (route) => {
    const response = await route.fetch();
    const lessons = await response.json();
    await route.fulfill({
      response,
      json: lessons.map((item: object) => ({ ...item, hasAudio: state === 'processing' })),
    });
  });
  await page.goto(`/collection/${id}`);
  const panel = page.getByTestId('audiobook-panel');
  await panel.getByRole('button', { name: 'Male', exact: true }).click();
  await panel.getByRole('button', { name: 'Generate audiobook' }).click();
  await expect(panel.getByText('Queue #3')).toBeVisible();
  await expect(panel.getByText('1 of 2 chapters ready')).toBeVisible({ timeout: 10000 });
  await expect(
    panel.getByText('Ready chapters can be played while the rest generate.'),
  ).toBeVisible();
  await panel.getByRole('button', { name: 'Chapter one' }).click();
  await expect(panel.locator('audio')).toBeVisible();
  await panel.getByRole('button', { name: 'Cancel' }).click();
  state = 'limit';
  await panel.getByRole('button', { name: 'Generate audiobook' }).click();
  await expect(panel.getByRole('alert')).toContainText('already have an audiobook');
  await expect(panel.getByRole('alert').getByRole('link', { name: 'See plans' })).toHaveAttribute(
    'href',
    '/pricing',
  );
});

test('catalog books do not show the private audiobook panel', async ({ page, request }) => {
  const id = 'library-af-audiobook-test';
  await request.post(apiUrl('/api/collections'), {
    data: { id, title: 'Catalog test', language: 'af' },
  });
  await page.goto(`/collection/${id}`);
  await expect(page.getByText('Catalog test')).toBeVisible();
  await expect(page.getByTestId('audiobook-panel')).toHaveCount(0);
});
