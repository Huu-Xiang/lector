import { expect, test } from '@playwright/test';
import { apiUrl } from './api';

declare global {
  interface Window {
    nativeSystemTest: {
      calls: Array<{ name: string; options: unknown }>;
      listeners: Record<string, (event: unknown) => void>;
      confirmed: boolean;
      scroll: ScrollToOptions | null;
    };
  }
}

test.use({
  viewport: { width: 393, height: 852 },
  userAgent: 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 ReadfoxApp/1',
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const state: Window['nativeSystemTest'] = {
      calls: [],
      listeners: {},
      confirmed: false,
      scroll: null,
    };
    window.nativeSystemTest = state;
    const callbacks = new Map<string, Set<(event: unknown) => void>>();
    const plugin = (name: string, methods: string[]) => ({
      ...Object.fromEntries(
        methods.map((method) => [
          method,
          async (options?: unknown) => {
            state.calls.push({ name: `${name}.${method}`, options });
            return method === 'confirm' ? { confirmed: state.confirmed } : {};
          },
        ]),
      ),
      addListener: async (event: unknown, callback?: (event: unknown) => void) => {
        const key = `${name}.${event}`;
        const handlers = callbacks.get(key) ?? new Set<(event: unknown) => void>();
        callbacks.set(key, handlers);
        if (callback) handlers.add(callback);
        state.listeners[key] = (event) => handlers.forEach((handler) => handler(event));
        return {
          remove: () => {
            if (callback) handlers.delete(callback);
            if (handlers.size === 0) {
              callbacks.delete(key);
              delete state.listeners[key];
            }
          },
        };
      },
    });
    window.Capacitor = {
      isNativePlatform: () => true,
      isPluginAvailable: (name) =>
        ['NativeTabBar', 'NativeRefresh', 'NativeActionSheet'].includes(name),
      Plugins: {
        NativeTabBar: plugin('NativeTabBar', [
          'configure',
          'select',
          'show',
          'hide',
          'setBadge',
          'setAppearance',
        ]),
        NativeRefresh: plugin('NativeRefresh', ['setEnabled', 'endRefreshing']),
        NativeActionSheet: plugin('NativeActionSheet', ['confirm']),
      },
    };
  });
});

test('native refresh and reselect events reach the app and respect Reduce Motion', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/me');
  await expect
    .poll(() => page.evaluate(() => Object.keys(window.nativeSystemTest.listeners)))
    .toContain('NativeRefresh.refresh');
  await expect
    .poll(() => page.evaluate(() => Object.keys(window.nativeSystemTest.listeners)))
    .toContain('NativeTabBar.tabReselected');
  await page.evaluate(() => {
    window.scrollTo = ((options: ScrollToOptions) => {
      window.nativeSystemTest.scroll = options;
    }) as typeof window.scrollTo;
    window.nativeSystemTest.calls = [];
    window.nativeSystemTest.listeners['NativeTabBar.tabReselected']({ id: '/me' });
    window.nativeSystemTest.listeners['NativeRefresh.refresh']({});
  });
  await expect
    .poll(() => page.evaluate(() => window.nativeSystemTest.scroll))
    .toEqual({ top: 0, behavior: 'auto' });
  await expect
    .poll(() => page.evaluate(() => window.nativeSystemTest.calls.map((call) => call.name)))
    .toContain('NativeRefresh.endRefreshing');
  await page.goto('/practice');
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.nativeSystemTest.calls
            .filter((call) => call.name === 'NativeRefresh.setEnabled')
            .at(-1)?.options,
      ),
    )
    .toEqual({ enabled: false });
});

test('Discover refresh reloads the catalog and active feed without hiding native tabs', async ({
  page,
}) => {
  let catalogRequests = 0;
  let feedRequests = 0;
  await page.request.put(apiUrl('/api/settings/targetLanguage'), { data: { value: 'en' } });
  await page.addInitScript(() => localStorage.setItem('lector-target-language', 'en'));
  await page.route('**/api/library/catalog?*', (route) => {
    catalogRequests++;
    return route.fulfill({ json: { books: [] } });
  });
  await page.route('**/api/reading-feed?*', (route) => {
    feedRequests++;
    return route.fulfill({ json: { articles: [] } });
  });
  try {
    await page.goto('/discover');
    await expect(page.getByTestId('free-books-no-match')).toBeVisible();
    await page.getByTestId('discover-tab-articles').click();
    await expect(page.getByTestId('reading-feed-empty')).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.nativeSystemTest.calls
              .filter((call) => call.name === 'NativeRefresh.setEnabled')
              .at(-1)?.options,
        ),
      )
      .toEqual({ enabled: true });
    const beforeCatalog = catalogRequests;
    const beforeFeed = feedRequests;
    await page.evaluate(() => window.nativeSystemTest.listeners['NativeRefresh.refresh']({}));
    await expect.poll(() => catalogRequests).toBeGreaterThan(beforeCatalog);
    await expect.poll(() => feedRequests).toBeGreaterThan(beforeFeed);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => window.nativeSystemTest.calls.map((call) => call.name)))
      .toContain('NativeTabBar.show');
  } finally {
    await page.request.put(apiUrl('/api/settings/targetLanguage'), { data: { value: 'af' } });
  }
});

test('native deletion cancellation preserves a collection and confirmation removes it', async ({
  page,
}) => {
  const response = await page.request.post(apiUrl('/api/collections'), {
    data: { title: 'Native confirmation test', language: 'af' },
  });
  expect(response.ok()).toBe(true);
  const { id } = await response.json();
  try {
    await page.goto(`/collection/${id}`);
    await page.getByRole('button', { name: 'Book actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.nativeSystemTest.calls.filter(
              (call) => call.name === 'NativeActionSheet.confirm',
            ).length,
        ),
      )
      .toBe(1);
    await expect(
      page.getByRole('heading', { name: 'Native confirmation test', exact: true }),
    ).toBeVisible();
    await page.evaluate(() => {
      window.nativeSystemTest.confirmed = true;
    });
    await page.getByRole('button', { name: 'Book actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
    await expect(page).toHaveURL('/');
    expect((await page.request.get(apiUrl(`/api/collections/${id}`))).status()).toBe(404);
  } finally {
    await page.request.delete(apiUrl(`/api/collections/${id}`));
  }
});
