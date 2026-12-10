import { expect, test } from '@playwright/test';
import { apiUrl } from './api';

test.use({ userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_7 like Mac OS X) ReadfoxApp/1' });

for (const plugin of [false, true]) {
  test(`native navigation follows Split View width with plugin=${plugin}`, async ({ page }) => {
    if (plugin) {
      await page.addInitScript(() => {
        const state = Object.assign(window, {
          testTabVisible: null as boolean | null,
          testGlassCalls: 0,
        });
        window.Capacitor = {
          isNativePlatform: () => true,
          isPluginAvailable: (name) => name === 'NativeTabBar',
          Plugins: {
            NativeTabBar: {
              configure: async () => {},
              setGlassFrame: async () => {
                state.testGlassCalls++;
                return { shown: true };
              },
              show: async () => {
                state.testTabVisible = true;
              },
              hide: async () => {
                state.testTabVisible = false;
              },
            },
          },
        };
      });
    }
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto('/settings');
    for (const [width, height] of [
      [768, 1024],
      [820, 1180],
      [1024, 768],
      [1180, 820],
      [500, 820],
      [375, 820],
      [767, 820],
      [768, 1024],
    ]) {
      await page.setViewportSize({ width, height });
      const regular = width >= 768;
      const sidebar = page.locator('.app-sidebar');
      if (regular) {
        await expect(sidebar).toBeVisible();
        await expect(
          sidebar.locator(
            'a[href^="/subscribe"], a[href^="/pricing"], a[href^="/checkout"], a[href^="/install"]',
          ),
        ).toHaveCount(0);
        await expect(page.locator('.native-topbar')).toBeHidden();
        await expect(page.locator('.native-bottom-nav')).toBeHidden();
        await expect(page.locator('.app-bottom-spacer')).toBeHidden();
      } else {
        await expect(sidebar).toBeHidden();
        await expect(page.locator('.native-topbar')).toBeVisible();
        if (!plugin) await expect(page.locator('.native-bottom-nav')).toBeVisible();
      }
      if (plugin) {
        expect(
          await page.evaluate(
            () => (window as unknown as { testGlassCalls: number }).testGlassCalls,
          ),
        ).toBe(0);
        await expect
          .poll(() =>
            page.evaluate(() => (window as unknown as { testTabVisible: boolean }).testTabVisible),
          )
          .toBe(!regular);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
  });
}

test('regular iPad screens and reader stay within the available window', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  for (const route of [
    '/',
    '/discover',
    '/vocab',
    '/practice',
    '/journal',
    '/stats',
    '/me',
    '/feedback',
  ]) {
    await page.goto(route);
    await expect(page.getByRole('main')).toBeVisible();
    await expect(page.locator('.app-sidebar')).toBeVisible();
    await expect(page.locator('.native-bottom-nav')).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  }
});

test('reader measure and lookup stay bounded in portrait and landscape', async ({ page }) => {
  const created = await page.request.post(apiUrl('/api/collections'), {
    data: { title: 'iPad reader layout', language: 'af' },
  });
  expect(created.ok()).toBeTruthy();
  const { id } = await created.json();
  try {
    const lesson = await page.request.post(apiUrl(`/api/collections/${id}/lessons`), {
      data: { title: 'Reader layout', textContent: 'Die tuin is groen. '.repeat(200) },
    });
    expect(lesson.ok()).toBeTruthy();
    const lessons = await (await page.request.get(apiUrl(`/api/collections/${id}/lessons`))).json();
    for (const [width, height] of [
      [820, 1180],
      [1180, 820],
      [1024, 768],
    ]) {
      await page.setViewportSize({ width, height });
      await page.goto(`/read/${lessons[0].id}`);
      const text = page.locator('.reader-scroll-pane .reader-text').first();
      await expect(text).toBeVisible();
      expect((await text.boundingBox())!.width).toBeLessThanOrEqual(780);
      await text.locator('[data-word-state]').first().click();
      const lookup = page.getByTestId('translation-drawer');
      await expect(lookup).toHaveAttribute('aria-hidden', 'false');
      const box = (await lookup.boundingBox())!;
      expect(box.width).toBeLessThanOrEqual(600);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(height + 1);
    }
  } finally {
    await page.request.delete(apiUrl(`/api/collections/${id}`));
  }
});
