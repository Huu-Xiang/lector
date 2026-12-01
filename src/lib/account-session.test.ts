import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  refetch: vi.fn(),
  nativeRefresh: vi.fn(),
  isLocalNative: vi.fn(),
  getSession: vi.fn(),
}));
vi.mock('./auth-client', () => ({
  authClient: {
    getSession: mocks.getSession,
    $store: { atoms: { session: { get: () => ({ refetch: mocks.refetch }) } } },
  },
}));
vi.mock('./native-session', () => ({
  isLocalNative: mocks.isLocalNative,
  refreshNativeAccountSession: mocks.nativeRefresh,
}));

import { getAccountSession, refreshAccountSession } from './account-session';

beforeEach(() => vi.resetAllMocks());

it('web facade delegates to the existing cookie session client', async () => {
  mocks.isLocalNative.mockReturnValue(false);
  mocks.getSession.mockResolvedValue({ data: { user: { id: 'web' } } });
  expect((await getAccountSession()).data?.user.id).toBe('web');
  expect(mocks.getSession).toHaveBeenCalledOnce();
});

it('refreshes the subscribed Better Auth store while bypassing the cookie cache', async () => {
  mocks.isLocalNative.mockReturnValue(false);
  await refreshAccountSession();
  expect(mocks.refetch).toHaveBeenCalledWith({ query: { disableCookieCache: true } });
  expect(mocks.nativeRefresh).not.toHaveBeenCalled();
});

it('refreshes the native account store for the local iOS bundle', async () => {
  mocks.isLocalNative.mockReturnValue(true);
  await refreshAccountSession();
  expect(mocks.nativeRefresh).toHaveBeenCalledTimes(1);
  expect(mocks.refetch).not.toHaveBeenCalled();
});
