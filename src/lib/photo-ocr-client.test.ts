import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  compressPageImage,
  cropFigureFromImage,
  figureCropRect,
  originalPhotoPages,
  replaceFigurePlaceholders,
} from './photo-ocr-client';
const url = '/api/import/photo-assets/11111111-1111-4111-8111-111111111111.jpg';
afterEach(() => vi.unstubAllGlobals());

describe('photo OCR image and Markdown helpers', () => {
  it('scales normalized boxes with 2 percent padding, clamped to the page', () => {
    expect(figureCropRect(1600, 800, [100, 200, 500, 600])).toEqual([288, 64, 704, 352]);
    expect(figureCropRect(1600, 800, [0, 0, 1000, 1000])).toEqual([0, 0, 1600, 800]);
    expect(() => figureCropRect(100, 100, [50, 50, 20, 20])).toThrow();
    expect(() => figureCropRect(100, 100, [NaN, 0, 10, 10])).toThrow();
  });
  it('keeps archival spelling, escapes caption Markdown, and preserves missing figures', () => {
    const result = replaceFigurePlaceholders('progris riport [[FIGURE:fig1]] [[FIGURE:missing]]', {
      fig1: { url, caption: 'Figure [1] *plot*' },
    });
    expect(result).toContain('progris riport');
    expect(result).toContain(`![Figure \\[1\\] \\*plot\\*](${url})`);
    expect(result).toContain('*Figure \\[1\\] \\*plot\\**');
    expect(result).toContain('[[FIGURE:missing]]');
    expect(
      replaceFigurePlaceholders('[[FIGURE:fig1]]', {
        fig1: { url: 'javascript:alert(1)', caption: 'bad' },
      }),
    ).toBe('[[FIGURE:fig1]]');
    expect(replaceFigurePlaceholders('[[FIGURE:__proto__]]', {})).toBe('[[FIGURE:__proto__]]');
  });
  it('accepts only bounded original page metadata and private photo URLs', () => {
    expect(originalPhotoPages('{bad')).toEqual([]);
    expect(
      originalPhotoPages(JSON.stringify({ kind: 'youtube', originalPages: [{ page: 1, url }] })),
    ).toEqual([]);
    expect(
      originalPhotoPages(
        JSON.stringify({
          kind: 'photo-ocr',
          originalPages: [
            null,
            { page: 1, url },
            { page: -1, url },
            { page: 2, url: 'https://evil.example/x' },
          ],
        }),
      ),
    ).toEqual([{ page: 1, url }]);
  });
  it('compresses to 1600px JPEG at 0.82, crops at 0.88, and releases object URLs', async () => {
    const context = { fillStyle: '', fillRect: vi.fn(), drawImage: vi.fn() };
    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => context),
      toDataURL: vi.fn(() => 'data:image/jpeg;base64,/9j/'),
    };
    vi.stubGlobal('document', { createElement: () => canvas });
    vi.stubGlobal(
      'Image',
      class {
        naturalWidth = 3200;
        naturalHeight = 2400;
        onload?: () => void;
        set src(_value: string) {
          queueMicrotask(() => this.onload?.());
        }
      },
    );
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:page', revokeObjectURL });
    await compressPageImage({ type: 'image/png', size: 123 } as File);
    expect([canvas.width, canvas.height]).toEqual([1600, 1200]);
    expect(canvas.toDataURL).toHaveBeenCalledWith('image/jpeg', 0.82);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:page');
    cropFigureFromImage(
      { naturalWidth: 1600, naturalHeight: 800 } as HTMLImageElement,
      [100, 200, 500, 600],
    );
    expect(canvas.toDataURL).toHaveBeenCalledWith('image/jpeg', 0.88);
    expect(context.drawImage).toHaveBeenLastCalledWith(
      expect.anything(),
      288,
      64,
      704,
      352,
      0,
      0,
      704,
      352,
    );
  });
  it('rejects non-images and oversized source files', async () => {
    await expect(compressPageImage({ type: 'application/pdf', size: 123 } as File)).rejects.toThrow(
      'INVALID_IMAGE',
    );
    await expect(
      compressPageImage({ type: 'image/png', size: 41 * 1024 * 1024 } as File),
    ).rejects.toThrow('INVALID_IMAGE');
  });
});
