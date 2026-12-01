import { afterEach, expect, it, vi } from 'vitest';
import { readNativeImage, writeNativeImage, removeNativeImages } from './native-images';
afterEach(() => vi.unstubAllGlobals());
it('stores downloaded images in native DATA without Cache Storage, with MIME and account-scoped paths', async () => {
  const files = new Map<string, string>();
  const fs = {
    writeFile: vi.fn(async ({ path, data }: { path: string; data: string }) => {
      files.set(path, data);
    }),
    readFile: vi.fn(async ({ path }: { path: string }) => ({ data: files.get(path) })),
    rmdir: vi.fn(async () => {}),
  };
  vi.stubGlobal('window', {
    location: { protocol: 'capacitor:', hostname: 'localhost', port: '' },
    __ENV__: { IOS_LOCAL_BUNDLE: '1' },
    Capacitor: { Plugins: { Filesystem: fs } },
  });
  vi.stubGlobal('caches', undefined);
  await writeNativeImage(
    'book-a',
    'https://readfox.app/api/assets/1',
    new Blob(['abc'], { type: 'image/png' }),
  );
  const blob = await readNativeImage('book-a', 'https://readfox.app/api/assets/1');
  expect(blob?.type).toBe('image/png');
  expect(await blob?.text()).toBe('abc');
  expect(await readNativeImage('book-b', 'https://readfox.app/api/assets/1')).toBeNull();
  expect(fs.writeFile).toHaveBeenCalledWith(
    expect.objectContaining({ directory: 'DATA', recursive: true }),
  );
  await removeNativeImages('book-a');
  expect(fs.rmdir).toHaveBeenCalled();
});
