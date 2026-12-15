import { afterEach, describe, expect, it, vi } from 'vitest';
import { assetUrl } from './asset-url';

afterEach(() => vi.unstubAllGlobals());
describe('import image URLs', () => {
  it('uses the configured web or native runtime API origin', () => {
    vi.stubGlobal('window', { __ENV__: { API_URL: 'https://api.readfox.example/' } });
    expect(assetUrl('/api/import/photo-assets/photo.jpg')).toBe(
      'https://api.readfox.example/api/import/photo-assets/photo.jpg',
    );
    expect(assetUrl('/api/assets/photo')).toBe('https://api.readfox.example/api/assets/photo');
    expect(assetUrl('https://cdn.example/photo.jpg')).toBe('https://cdn.example/photo.jpg');
    expect(assetUrl('/library-covers/en/book.webp')).toBe('/library-covers/en/book.webp');
  });
});
