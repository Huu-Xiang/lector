import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: '../e2e',
  testMatch: 'ios-static-*.spec.ts',
  workers: 1,
  use: {
    baseURL: 'http://readfox.local',
    ...devices['iPhone 13'],
    defaultBrowserType: 'chromium',
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH },
  },
});
