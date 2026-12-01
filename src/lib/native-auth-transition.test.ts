import { afterEach, beforeEach, expect, it, vi } from 'vitest';
vi.mock('./sign-out', () => ({ forgetLocalData: vi.fn().mockResolvedValue(undefined) }));
import { forgetLocalData } from './sign-out';
import { authenticateNative, invalidateNativeSession } from './native-session';
const authenticate = vi.fn();
const verifyIdentity = vi.fn().mockResolvedValue(undefined);
const replace = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('window', {
    location: { protocol: 'capacitor:', hostname: 'localhost', port: '', replace },
    __ENV__: { IOS_LOCAL_BUNDLE: '1', API_URL: 'https://readfox.app' },
    Capacitor: {
      Plugins: {
        NativeCredentials: {
          authenticate,
          verifyIdentity,
          clear: vi.fn(),
          access: vi.fn().mockResolvedValue({
            issuer: 'https://readfox.app',
            accessToken: 'rfna_' + 'a'.repeat(64),
            accessExpiresAt: Date.now() + 300000,
          }),
        },
      },
    },
  });
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ user: { id: 'account-a' }, session: { id: 'session-a' } })),
      ),
  );
  invalidateNativeSession();
});
afterEach(() => vi.unstubAllGlobals());
it('quarantines the v1 file during reauthentication and records identity after server verification', async () => {
  authenticate.mockResolvedValue({ authenticated: true });
  expect(await authenticateNative('login')).toBe(true);
  expect(forgetLocalData).toHaveBeenCalledExactlyOnceWith({ preserveOfflineFiles: true });
  expect(verifyIdentity).toHaveBeenCalledOnce();
});
it('purges the preserved file after successful account deletion', async () => {
  authenticate.mockResolvedValue({ authenticated: false, deleted: true });
  expect(await authenticateNative('delete')).toBe(false);
  expect(forgetLocalData).toHaveBeenNthCalledWith(1, { preserveOfflineFiles: true });
  expect(forgetLocalData).toHaveBeenNthCalledWith(2);
  expect(replace).toHaveBeenCalledWith('/welcome');
  expect(verifyIdentity).not.toHaveBeenCalled();
});
