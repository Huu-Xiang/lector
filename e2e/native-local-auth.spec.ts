import { test, expect } from '@playwright/test';
import { nativeAccount, nativeApi, installNativeTestBridge } from './native-local-harness';
test.skip(!!process.env.E2E_EXTERNAL_SERVER, 'requires isolated cloud API');
test('native login → bootstrap → library → logout rejects all prior device credentials', async ({
  page,
  request,
}) => {
  const device = await nativeAccount();
  await installNativeTestBridge(page, device);
  const statuses = await page.evaluate(async () => {
    const fetcher = (window as unknown as { nativeTestFetch: typeof fetch }).nativeTestFetch;
    return Promise.all(
      [
        '/api/bootstrap',
        '/api/collections?language=en',
        '/api/native-session',
        '/api/admin/users',
        '/api/tokens',
      ].map(async (path) => (await fetcher(path)).status),
    );
  });
  expect(statuses).toEqual([200, 200, 200, 403, 403]);
  const revoke = await request.post(nativeApi + '/api/native-session/revoke', {
    headers: { Origin: 'capacitor://localhost', 'x-readfox-auth-transport': 'device-v1' },
    data: { refreshToken: device.refreshToken },
  });
  expect(revoke.status()).toBe(200);
  expect(
    (
      await request.get(nativeApi + '/api/bootstrap', {
        headers: { Authorization: `Bearer ${device.accessToken}` },
      })
    ).status(),
  ).toBe(401);
  expect(
    (
      await request.post(nativeApi + '/api/native-session/refresh', {
        headers: { Origin: 'capacitor://localhost', 'x-readfox-auth-transport': 'device-v1' },
        data: { refreshToken: device.refreshToken },
      })
    ).status(),
  ).toBe(401);
});
test('native preflight is unauthenticated and arbitrary origins get no credential grant', async ({
  request,
}) => {
  const allowed = await request.fetch(nativeApi + '/api/bootstrap', {
    method: 'OPTIONS',
    headers: {
      Origin: 'capacitor://localhost',
      'Access-Control-Request-Headers': 'authorization,range',
    },
  });
  expect(allowed.status()).toBe(204);
  expect(allowed.headers()['access-control-allow-origin']).toBe('capacitor://localhost');
  const denied = await request.fetch(nativeApi + '/api/bootstrap', {
    method: 'OPTIONS',
    headers: { Origin: 'null' },
  });
  expect(denied.headers()['access-control-allow-credentials']).toBeUndefined();
});
