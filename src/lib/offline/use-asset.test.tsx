import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const hooks = vi.hoisted(() => ({ effects: [] as (() => (() => void) | void)[], set: vi.fn() }));
vi.mock('react', () => ({
  useEffect: (fn: () => () => void) => hooks.effects.push(fn),
  useState: () => [null, hooks.set],
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
}));
vi.mock('./books', () => ({ resolveDownloadedAsset: async () => null }));
vi.mock('./covers', () => ({ readCachedCover: async () => null }));
const fetcher = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api-base', () => ({ apiBase: () => 'https://readfox.app', apiFetch: fetcher }));
import { useOfflineAsset } from './use-asset';
import { setOfflineUser } from './identity';
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const settle = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
beforeEach(() => {
  vi.stubGlobal('window', {
    location: { protocol: 'capacitor:', hostname: 'localhost', port: '' },
    __ENV__: { IOS_LOCAL_BUNDLE: '1', API_URL: 'https://readfox.app' },
  });
  hooks.effects = [];
  hooks.set.mockReset();
  fetcher.mockReset();
  setOfflineUser('a');
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:private');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
});
afterEach(() => {
  setOfflineUser(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it('private images remain hidden until authenticated bytes arrive, and cleanup revokes their Blob', async () => {
  fetcher.mockResolvedValue(new Response(png, { headers: { 'Content-Type': 'image/png' } }));
  expect(useOfflineAsset('/api/assets/1')).toBeUndefined();
  const cleanup = hooks.effects[0]();
  await settle();
  expect(fetcher).toHaveBeenCalledWith(
    '/api/assets/1',
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  expect(hooks.set).toHaveBeenCalledWith(
    expect.objectContaining({ url: 'blob:private', source: '/api/assets/1' }),
  );
  cleanup?.();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:private');
});
it('logout while downloading discards bytes before Blob creation', async () => {
  let deliver!: (value: Response) => void;
  fetcher.mockImplementation(
    () =>
      new Promise((resolve) => {
        deliver = resolve;
      }),
  );
  useOfflineAsset('/api/assets/1');
  const cleanup = hooks.effects[0]();
  await settle();
  setOfflineUser(null);
  cleanup?.();
  deliver(new Response(png, { headers: { 'Content-Type': 'image/png' } }));
  await settle();
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  expect(hooks.set).not.toHaveBeenCalled();
});

it('loads photo page assets through the native authenticated image path', async () => {
  fetcher.mockResolvedValue(new Response(png, { headers: { 'Content-Type': 'image/png' } }));
  const source = '/api/import/photo-assets/11111111-1111-4111-8111-111111111111.png';
  expect(useOfflineAsset(source)).toBeUndefined();
  const cleanup = hooks.effects[0]();
  await settle();
  expect(fetcher).toHaveBeenCalledWith(
    source,
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  expect(hooks.set).toHaveBeenCalledWith(expect.objectContaining({ source, url: 'blob:private' }));
  cleanup?.();
});
