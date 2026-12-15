import { afterEach, expect, it, vi } from 'vitest';
import { privateAssetPath, bundledCover, imageBlob } from './native-assets';
afterEach(() => vi.unstubAllGlobals());
it('classifies local private assets and exact bundled covers without trusting opaque origins', () => {
  vi.stubGlobal('window', {
    location: { protocol: 'capacitor:', hostname: 'localhost', port: '' },
    __ENV__: { IOS_LOCAL_BUNDLE: '1', API_URL: 'https://readfox.app' },
  });
  expect(privateAssetPath('/api/assets/1')).toBe('/api/assets/1');
  expect(privateAssetPath('/api/import/photo-assets/1.jpg')).toBe('/api/import/photo-assets/1.jpg');
  expect(privateAssetPath('https://evil.test/api/import/photo-assets/1.jpg')).toBeNull();
  expect(privateAssetPath('https://readfox.app/api/assets/1')).toBe('/api/assets/1');
  expect(privateAssetPath('https://evil.test/api/assets/1')).toBeNull();
  expect(privateAssetPath('/api/assets/1?token=leak')).toBeNull();
  expect(bundledCover('capacitor://localhost/library-covers/en/book.webp')).toBe(true);
  expect(bundledCover('evil://localhost/library-covers/en/book.webp')).toBe(false);
  expect(bundledCover('capacitor://evil/library-covers/en/book.webp')).toBe(false);
});
it('validates MIME, corrupt bytes, SVG content and image size', async () => {
  await expect(
    imageBlob(
      new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), {
        headers: { 'Content-Type': 'image/png' },
      }),
    ),
  ).resolves.toBeInstanceOf(Blob);
  await expect(
    imageBlob(new Response('bad', { headers: { 'Content-Type': 'image/png' } })),
  ).rejects.toThrow();
  await expect(
    imageBlob(
      new Response('<svg><script>alert(1)</script></svg>', {
        headers: { 'Content-Type': 'image/svg+xml' },
      }),
    ),
  ).rejects.toThrow();
  await expect(
    imageBlob(
      new Response('large', {
        headers: { 'Content-Type': 'image/png', 'Content-Length': '9999999' },
      }),
    ),
  ).rejects.toThrow();
});
