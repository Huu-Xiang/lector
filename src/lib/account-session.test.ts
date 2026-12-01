import { afterEach, expect, it, vi } from 'vitest';
const getSession = vi.fn().mockResolvedValue({ data: { user: { id: 'web' } } });
vi.mock('./auth-client', () => ({ authClient: { getSession } }));
afterEach(() => vi.unstubAllGlobals());
it('web facade delegates to the existing cookie session client', async () => {
  const { getAccountSession } = await import('./account-session');
  expect((await getAccountSession()).data?.user.id).toBe('web');
  expect(getSession).toHaveBeenCalledOnce();
});
