import { test, expect } from '@playwright/test';
import { API_BASE } from './api';

test('browser clip saves privately and opens the reader; empty content is rejected', async ({
  request,
  page,
}) => {
  const rejected = await request.post(`${API_BASE}/api/extract-url/clip`, {
    data: { url: 'https://example.com', html: '' },
  });
  expect(rejected.status()).toBe(400);
  const response = await request.post(`${API_BASE}/api/extract-url/clip`, {
    data: {
      url: 'https://example.com',
      title: 'Clipper journey',
      selectedText: 'This article is saved for personal language study.',
      language: 'en',
      save: true,
    },
  });
  expect(response.ok()).toBeTruthy();
  const result = await response.json();
  try {
    const lesson = await request.get(`${API_BASE}/api/lessons/${result.lessonId}?language=en`);
    expect(lesson.ok()).toBeTruthy();
    expect((await lesson.json()).collectionId).toBe(result.collectionId);
    await page.goto(result.readUrl);
    await expect(page.locator('main')).toContainText('personal');
  } finally {
    await request.delete(`${API_BASE}/api/collections/${result.collectionId}?language=en`);
  }
});
