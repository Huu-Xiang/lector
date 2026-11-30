import { readFile } from 'node:fs/promises';
import path from 'node:path';
import postcss from 'postcss';
import tailwindcss from '@tailwindcss/postcss';
import { expect, test, type Page } from '@playwright/test';

let css: string;

test.use({ viewport: { width: 393, height: 852 } });

test.beforeAll(async () => {
  const from = path.resolve('src/app/globals.css');
  const result = await postcss([tailwindcss()]).process(await readFile(from, 'utf8'), { from });
  // Desktop browsers expose zero safe-area insets; exercise the real cascade with 59px.
  css = result.css.replaceAll('env(safe-area-inset-top)', '59px');
});

async function renderShell(page: Page, { beta = false, topbar = true, native = true } = {}) {
  await page.setContent(`
    <html ${native ? 'data-native-app' : ''} lang="zh-CN">
      <body class="font-sans">
        <div>
          ${beta ? '<aside class="readfox-beta-notice px-4 py-2.5"><a>Beta 书库</a></aside>' : ''}
          ${topbar ? '<header class="native-topbar sticky top-0 pt-[env(safe-area-inset-top)]"><span>书库</span></header>' : ''}
          <main style="min-height: 200vh">书库 書庫 日本語 한국어</main>
          <p class="reading-probe" style="font-family: var(--font-reading)">书库 書庫 日本語 한국어</p>
          <nav class="ipad-tabs">书库</nav>
        </div>
      </body>
    </html>
  `);
  await page.addStyleTag({ content: css });
}

for (const [locale, preferredFont] of [
  ['zh-CN', 'PingFang SC'],
  ['zh-TW', 'PingFang TC'],
  ['zh-HK', 'PingFang TC'],
  ['zh-Hant', 'PingFang TC'],
  ['ja', 'Hiragino Sans'],
  ['ko', 'Apple SD Gothic Neo'],
]) {
  test(`${locale} has local CJK fonts without downloaded font variables`, async ({ page }) => {
    await renderShell(page);
    await page.evaluate((lang) => {
      document.documentElement.lang = lang;
    }, locale);
    for (const appearance of ['', 'classic', 'modern', 'glass']) {
      await page.evaluate((value) => {
        if (value) document.documentElement.setAttribute('data-ios-appearance', value);
        else document.documentElement.removeAttribute('data-ios-appearance');
      }, appearance);
      for (const selector of ['body', 'main', '.reading-probe', '.ipad-tabs']) {
        const family = await page
          .locator(selector)
          .evaluate((element) => getComputedStyle(element).fontFamily);
        for (const font of ['PingFang SC', 'PingFang TC', 'Hiragino Sans', 'Apple SD Gothic Neo']) {
          expect(family, `${appearance}: ${selector}`).toContain(font);
        }
        const cjk = family.match(/PingFang SC|PingFang TC|Hiragino Sans|Apple SD Gothic Neo/g);
        expect(cjk?.[0]).toBe(preferredFont);
      }
    }
  });
}

for (const width of [393, 834]) {
  for (const beta of [false, true]) {
    for (const topbar of [false, true]) {
      test(`${width}px native safe area is counted once: beta=${beta}, topbar=${topbar}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 1000 });
        await renderShell(page, { beta, topbar });
        if (beta) {
          const notice = (await page.locator('.readfox-beta-notice').boundingBox())!;
          expect(notice.y).toBe(59);
        }
        if (topbar) {
          await expect(page.locator('.native-topbar')).toHaveCSS(
            'padding-top',
            beta ? '0px' : '59px',
          );
          const title = (await page.locator('.native-topbar span').boundingBox())!;
          if (beta) {
            const notice = (await page.locator('.readfox-beta-notice').boundingBox())!;
            expect(title.y).toBeCloseTo(notice.y + notice.height, 0);
          } else {
            expect(title.y).toBe(59);
          }
          await page.evaluate(() => window.scrollTo(0, 200));
          await expect
            .poll(async () => (await page.locator('.native-topbar').boundingBox())!.y)
            .toBe(beta ? 59 : 0);
        } else if (!beta) {
          expect((await page.locator('main').boundingBox())!.y).toBe(59);
        }
      });
    }
  }
}

test('web beta notice does not acquire native safe-area spacing', async ({ page }) => {
  await renderShell(page, { beta: true, native: false });
  expect((await page.locator('.readfox-beta-notice').boundingBox())!.y).toBe(0);
});
