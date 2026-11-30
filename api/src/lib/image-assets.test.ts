import '../test-guard';
import { describe, expect, test } from 'bun:test';
import { prepareLessonContent } from './image-assets';
import { MAX_IMAGE_BYTES, validateImages } from './image-validation';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN1sAAAAASUVORK5CYII=',
  'base64',
);
const uri = 'data:image/png;base64,' + png.toString('base64');

describe('inline import images', () => {
  test('supports image titles and reference destinations without changing fenced examples', () => {
    const text = `![a](${uri} "title")\n\n![ref][photo]\n\n[photo]: ${uri}\n\n\`\`\`md\n![example](${uri})\n\`\`\``;
    const result = prepareLessonContent(text);
    expect(result.images).toHaveLength(1);
    expect(result.markdown).toContain(`![a](/api/assets/${result.images[0].id} "title")`);
    expect(result.markdown).toContain(`[photo]: /api/assets/${result.images[0].id}`);
    expect(result.markdown).toContain(`![example](${uri})`);
  });
  test('decodes charset SVG and percent-encoded binary image data', () => {
    const svg = prepareLessonContent(
      '![svg](data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22/%3E)',
    );
    expect(svg.images[0].mimeType).toBe('image/svg+xml');
    const binary = prepareLessonContent(
      '![png](data:image/png,' +
        [...png].map((b) => '%' + b.toString(16).padStart(2, '0')).join('') +
        ')',
    );
    expect(binary.images[0].data).toEqual(png);
  });
  test('bounds per-image and total bytes and rejects mismatched MIME data', () => {
    expect(() =>
      validateImages([
        { id: 'big', mimeType: 'image/png', data: Buffer.alloc(MAX_IMAGE_BYTES + 1) },
      ]),
    ).toThrow(/size limit/);
    expect(() => validateImages([{ id: 'bad', mimeType: 'image/jpeg', data: png }])).toThrow(
      /MIME/,
    );
    const large = Buffer.concat([png, Buffer.alloc(MAX_IMAGE_BYTES - png.length)]);
    expect(() =>
      validateImages(
        Array.from({ length: 11 }, (_, i) => ({
          id: String(i),
          mimeType: 'image/png',
          data: large,
        })),
      ),
    ).toThrow(/total size/);
  });
});

test('accepts a BOM-encoded UTF-16 SVG image', () => {
  const data = Buffer.from(
    '\ufeff<?xml version="1.0" encoding="utf-16"?><svg xmlns="http://www.w3.org/2000/svg"/>',
    'utf16le',
  );
  expect(() =>
    validateImages([{ id: 'svg-utf16', mimeType: 'image/svg+xml', data }]),
  ).not.toThrow();
});
