import { test, expect, type Page } from '@playwright/test';
import { apiUrl } from './api';

const SILENT_MP3 =
  'SUQzBAAAAAAAIlRTU0UAAAAOAAADTGF2ZjYzLjEuMTAyAAAAAAAAAAAAAAD/4xjEAAAAA0gAAAAATEFNRTQuMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/4xjEOwAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/4xjEdgAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/4xjEsQAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVU=';

async function book(page: Page) {
  const created = await page.request.post(apiUrl('/api/collections'), {
    data: { title: 'Neural audio test', language: 'af' },
  });
  expect(created.ok()).toBeTruthy();
  const { id } = await created.json();
  const chapter = await page.request.post(apiUrl(`/api/collections/${id}/lessons`), {
    data: {
      title: 'Neural chapter',
      textContent: 'Hallo wêreld. Dit is die tweede sin. Dit is die derde sin.',
    },
  });
  expect(chapter.ok()).toBeTruthy();
  const lessons = await (await page.request.get(apiUrl(`/api/collections/${id}/lessons`))).json();
  return { id: id as string, lessonId: lessons[0].id as string };
}
async function configure(page: Page) {
  await page.route('**/api/tts/status', (route) =>
    route.fulfill({ json: { configured: true, provider: 'openai', supportsGender: true } }),
  );
  await page.addInitScript(() => {
    HTMLMediaElement.prototype.play = function () {
      this.dispatchEvent(new Event('playing'));
      return Promise.resolve();
    };
    HTMLMediaElement.prototype.pause = function () {};
  });
}

test('downloads book audio, plays offline, changes gender and clears cache', async ({
  page,
  context,
}) => {
  await configure(page);
  const requests: { rate: number; voiceGender: string }[] = [];
  await page.route('**/api/tts', (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({
      json: { audioContent: SILENT_MP3, contentType: 'audio/mpeg' },
    });
  });
  const fixture = await book(page);
  try {
    await page.goto(`/collection/${fixture.id}`);
    await page.getByTestId('book-audio-download').click();
    await expect(page.getByTestId('book-audio-download')).toHaveText('Audio cache · Remove');
    expect(requests).toHaveLength(3);
    expect(
      requests.every((request) => request.rate === 1 && request.voiceGender === 'female'),
    ).toBe(true);
    await page.goto(`/read/${fixture.lessonId}`);
    await page.getByTestId('listen-along-toggle').click();
    await expect(page.getByTestId('listen-voice-gender')).toHaveText('Voice');
    await page.getByTestId('listen-mode-shadow').click();
    await context.setOffline(true);
    await page.getByTestId('listen-play-pause').click();
    await expect(page.getByTestId('listen-play-pause')).toHaveAttribute('aria-label', 'Pause');
    await page.getByTestId('listen-speed').click();
    expect(requests).toHaveLength(3);
    await context.setOffline(false);
    await page.getByTestId('listen-voice-gender').click();
    await expect(page.getByRole('button', { name: 'Female', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.getByRole('button', { name: 'Play Male preview' }).click();
    await expect(page.getByRole('button', { name: 'Stop Male preview' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.getByRole('button', { name: 'Male', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Male', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.keyboard.press('Escape');
    await page.getByTestId('listen-voice-gender').click();
    await expect(page.getByRole('button', { name: 'Play Male preview' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await page.keyboard.press('Escape');
    await expect
      .poll(() => requests.filter((request) => request.voiceGender === 'male').length)
      .toBe(3);
    expect(requests.every((request) => request.rate === 1)).toBe(true);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: 'tmp/neural-listen-mobile.png' });
    await page.goto(`/collection/${fixture.id}`);
    await page.getByTestId('book-audio-download').click();
    await expect(page.getByTestId('book-audio-download')).toHaveText('Download book audio');
  } finally {
    await context.setOffline(false);
    await page.request.delete(apiUrl(`/api/collections/${fixture.id}`));
  }
});

test('quota failure keeps partial audio removable and no_audio never uses browser speech', async ({
  page,
}) => {
  await configure(page);
  let noAudio = false;
  await page.route('**/api/tts', (route) =>
    route.fulfill({
      status: noAudio ? 404 : 429,
      json: noAudio ? { noAudio: true } : { error: 'plan_limit' },
    }),
  );
  const fixture = await book(page);
  try {
    await page.goto(`/collection/${fixture.id}`);
    await page.getByTestId('book-audio-download').click();
    await expect(
      page.getByText('Could not download book audio. Check your connection and speech allowance.'),
    ).toBeVisible();
    await expect(page.getByTestId('book-audio-download')).toBeEnabled();
    await page.getByRole('button', { name: 'Audio cache · Remove', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Audio cache · Remove', exact: true }),
    ).toHaveCount(0);
    noAudio = true;
    await page.goto(`/read/${fixture.lessonId}`);
    await page.getByTestId('listen-along-toggle').click();
    await expect(page.getByTestId('listen-voice-gender')).toBeVisible();
    await page.evaluate(() => {
      Object.defineProperty(window.speechSynthesis, 'speak', {
        value: () => {
          throw new Error('Forbidden browser fallback');
        },
      });
    });
    await page.getByTestId('listen-play-pause').click();
    await expect(page.getByTestId('listen-tts-error')).toBeVisible();
    await expect(page.getByTestId('listen-play-pause')).toHaveAttribute('aria-label', 'Play');
  } finally {
    await page.request.delete(apiUrl(`/api/collections/${fixture.id}`));
  }
});

for (const mode of ['edge', 'failure', 'origin'] as const) {
  test(`geo audio ${mode} plays a chapter with automatic routing`, async ({ page }) => {
    await configure(page);
    const edgeRequests: { prefetch?: string[] }[] = [];
    let originRequests = 0;
    await page.route('https://audio-edge.example/**', async (route) => {
      if (route.request().url().endsWith('/health')) {
        if (mode === 'origin') await new Promise((resolve) => setTimeout(resolve, 150));
        return route.fulfill({ body: 'ok' });
      }
      edgeRequests.push(route.request().postDataJSON());
      if (mode === 'failure') return route.abort('failed');
      return route.fulfill({ contentType: 'audio/mpeg', body: Buffer.from(SILENT_MP3, 'base64') });
    });
    await page.route('**/api/tts/status', async (route) => {
      if (mode !== 'origin') await new Promise((resolve) => setTimeout(resolve, 150));
      return route.fulfill({
        json: {
          configured: true,
          edgeUrl: 'https://audio-edge.example',
          edgeToken: 'uid.exp.sig',
          edgeTokenExpiresAt: Date.now() + 7200000,
        },
      });
    });
    await page.route('**/api/tts', (route) => {
      originRequests++;
      return route.fulfill({ json: { audioContent: SILENT_MP3, contentType: 'audio/mpeg' } });
    });
    const fixture = await book(page);
    try {
      await page.goto(`/read/${fixture.lessonId}`);
      await page.getByTestId('listen-along-toggle').click();
      await page.getByTestId('listen-play-pause').click();
      await expect(page.getByTestId('listen-play-pause')).toHaveAttribute('aria-label', 'Pause');
      if (mode === 'edge') {
        expect(edgeRequests.some((request) => request.prefetch?.length === 2)).toBe(true);
        expect(originRequests).toBe(0);
      } else {
        expect(originRequests).toBeGreaterThan(0);
        if (mode === 'origin') expect(edgeRequests).toHaveLength(0);
        else expect(edgeRequests.length).toBeGreaterThan(0);
      }
    } finally {
      await page.request.delete(apiUrl(`/api/collections/${fixture.id}`));
    }
  });
}
