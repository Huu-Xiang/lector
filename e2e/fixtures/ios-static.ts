import { test as base, expect } from '@playwright/test';
import path from 'node:path';
import { readFile, stat } from 'node:fs/promises';
const root = path.resolve('ios-app/www');
const mime: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.txt': 'text/plain',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.webp': 'image/webp',
  '.png': 'image/png',
};
export const test = base.extend({
  page: async ({ page }, provide) => {
    await page.route('http://readfox.local/**', async (route) => {
      try {
        const url = new URL(route.request().url());
        let file = path.resolve(root, '.' + decodeURIComponent(url.pathname));
        if (file !== root && !file.startsWith(root + path.sep)) {
          await route.fulfill({ status: 403 });
          return;
        }
        if ((await stat(file)).isDirectory()) file = path.join(file, 'index.html');
        await route.fulfill({
          status: 200,
          contentType: mime[path.extname(file)] ?? 'application/octet-stream',
          body: await readFile(file),
        });
      } catch {
        await route.fulfill({ status: 404 });
      }
    });
    await provide(page);
  },
});
export { expect };
