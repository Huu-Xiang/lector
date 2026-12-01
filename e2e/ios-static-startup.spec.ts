import { test, expect } from './fixtures/ios-static';
test('offline first install opens welcome and public starter before any API result', async ({
  page,
}) => {
  const external: string[] = [];
  await page.route('https://**/*', (route) => {
    external.push(route.request().url());
    return route.abort();
  });
  await page.goto('/');
  await expect(page.getByTestId('native-welcome')).toBeVisible();
  await page.getByRole('link', { name: 'Read a first chapter', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'A Little Princess' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Les Petites Filles modèles' })).toBeVisible();
  expect(external.filter((url) => /\.(js|css|woff2)(\?|$)/.test(url))).toEqual([]);
});
test('switches bundled interface locale without a server refresh', async ({ page }) => {
  await page.route('https://**/*', (route) => route.abort());
  await page.goto('/welcome/');
  const select = page.getByTestId('ui-language-select');
  for (const locale of ['zh-CN', 'zh-TW', 'ja', 'ko', 'ru', 'en']) {
    await select.selectOption(locale);
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expect(page.getByTestId('native-welcome')).toBeVisible();
  }
});
test('loads the Russian English vocabulary bank entirely from the bundle', async ({ page }) => {
  await page.addInitScript(() => {
    window.Capacitor = { Plugins: { Preferences: { get: async () => ({ value: 'ru' }) } } };
  });
  await page.route('https://**/*', (route) => route.abort());
  await page.goto('/vocab-test/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
  await expect(page.locator('main')).toBeVisible();
  const bank = await page.evaluate(async () =>
    (await fetch('/native-data/en-ru-words.json')).json(),
  );
  expect(bank.answerLanguage).toBe('ru');
});
