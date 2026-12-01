import { test, expect } from './fixtures/ios-static';
test('finite reader/collection entries reload, retain coordinates and traverse history', async ({
  page,
}) => {
  for (const url of [
    '/read/view/?bookId=unseen-one&segment=4#word-2',
    '/read/view/?bookId=unseen-two',
    '/collection/view/?id=unseen',
  ]) {
    await page.goto(url);
    await expect(page.getByTestId('native-welcome')).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('native-welcome')).toBeVisible();
  }
  await page.goBack();
  await expect(page).toHaveURL(/bookId=unseen-two/);
  await page.goForward();
  await expect(page).toHaveURL(/id=unseen/);
});
test('fixed routes expose HTML and static RSC without a server fallback', async ({ page }) => {
  await page.goto('/');
  for (const route of ['read/view', 'collection/view', 'vocab-test', 'practice', 'settings']) {
    const responses = await page.evaluate(async (route) => {
      const html = await fetch(`/${route}/`);
      const rsc = await fetch(`/${route}/index.txt`);
      return {
        html: html.status,
        htmlType: html.headers.get('content-type'),
        rsc: rsc.status,
        rscType: rsc.headers.get('content-type'),
      };
    }, route);
    expect(responses.html).toBe(200);
    expect(responses.htmlType).toContain('text/html');
    expect(responses.rsc).toBe(200);
    expect(responses.rscType).toContain('text/plain');
  }
  expect(await page.evaluate(async () => (await fetch('/read/arbitrary-unexported/')).status)).toBe(
    404,
  );
});
