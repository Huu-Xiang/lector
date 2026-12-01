import { expect, request, type Page } from '@playwright/test';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
export const nativeApi = `http://localhost:${process.env.E2E_AUTH_API_PORT || '3462'}`;
export interface DeviceFixture {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: number;
}
export async function nativeAccount(): Promise<DeviceFixture> {
  const browser = await request.newContext({
    baseURL: nativeApi,
    extraHTTPHeaders: { Origin: nativeApi },
  });
  const email = `native-${randomBytes(8).toString('hex')}@e2e.test`;
  const password = 'native-test-password-123';
  try {
    expect(
      (
        await browser.post('/api/auth/sign-up/email', {
          data: { email, password, name: 'Native test' },
        })
      ).ok(),
    ).toBe(true);
    const outbox = path.join(__dirname, '..', 'tmp', 'e2e-data-cloud', 'emails.jsonl');
    let link: string | undefined;
    await expect
      .poll(() => {
        const mails = readFileSync(outbox, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line)) as { to: string; text: string }[];
        link = mails.find((mail) => mail.to === email)?.text.match(/https?:\/\/\S+/)?.[0];
        return Boolean(link);
      })
      .toBe(true);
    await browser.get(link!, { maxRedirects: 0 });
    expect(
      (await browser.post('/api/auth/sign-in/email', { data: { email, password } })).ok(),
    ).toBe(true);
    const verifier = randomBytes(32).toString('hex');
    const challenge = createHash('sha256').update(verifier).digest('hex');
    const finish = await browser.post('/api/auth/native-auth/finish', {
      headers: { 'x-readfox-auth-challenge': challenge, 'x-readfox-auth-transport': 'device-v1' },
      data: {},
    });
    expect(finish.ok()).toBe(true);
    const { code } = (await finish.json()) as { code: string };
    const native = await request.newContext({
      baseURL: nativeApi,
      extraHTTPHeaders: {
        Origin: 'capacitor://localhost',
        'x-readfox-auth-transport': 'device-v1',
      },
    });
    try {
      const redeemed = await native.post('/api/auth/native-auth/redeem', {
        headers: { 'x-readfox-auth-code': code, 'x-readfox-auth-verifier': verifier },
        data: {},
      });
      expect(redeemed.status()).toBe(200);
      expect(redeemed.headers()['set-cookie']).toBeUndefined();
      return (await redeemed.json()) as DeviceFixture;
    } finally {
      await native.dispose();
    }
  } finally {
    await browser.dispose();
  }
}
export async function installNativeTestBridge(page: Page, device: DeviceFixture) {
  await page.route('**/native-m1-harness', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>Native M1 integration</title><main id="result"></main>',
    }),
  );
  await page.goto('/native-m1-harness');
  await page.evaluate(
    ({ device, nativeApi }) => {
      // This bridge exists only in this test document; production has no test bypass.
      const bridge = {
        access: async () => ({
          accessToken: device.accessToken,
          accessExpiresAt: device.accessExpiresAt,
        }),
      };
      Object.assign(window, {
        Capacitor: { Plugins: { NativeCredentials: bridge } },
        nativeTestFetch: async (path: string, init: RequestInit = {}) => {
          const token = await bridge.access();
          return fetch(nativeApi + path, {
            ...init,
            credentials: 'omit',
            redirect: 'error',
            headers: { ...init.headers, Authorization: `Bearer ${token.accessToken}` },
          });
        },
      });
    },
    { device, nativeApi },
  );
}
