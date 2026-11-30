import { decodeXml } from './xml-text';

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMPORT_IMAGE_BYTES = 50 * 1024 * 1024;
export const MAX_IMPORT_IMAGES = 512;
export const IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/svg+xml',
  'image/avif',
]);

export interface ImportImage {
  id: string;
  mimeType: string;
  data: Buffer;
}

export function validateImage(mimeType: string, data: Buffer): void {
  if (!IMAGE_MIME_TYPES.has(mimeType)) throw new Error('Unsupported image MIME type');
  if (!data.length || data.length > MAX_IMAGE_BYTES)
    throw new Error('Image exceeds the size limit');
  const valid =
    mimeType === 'image/png'
      ? data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : mimeType === 'image/jpeg'
        ? data[0] === 255 && data[1] === 216 && data[2] === 255
        : mimeType === 'image/gif'
          ? /^GIF8[79]a/.test(data.toString('ascii', 0, 6))
          : mimeType === 'image/webp'
            ? data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP'
            : mimeType === 'image/avif'
              ? data.toString('ascii', 4, 8) === 'ftyp' &&
                /avif|avis/.test(data.toString('ascii', 8, 32))
              : /^(?:\s|<\?xml[^>]*\?>|<!--[\s\S]*?-->)*<svg[\s>]/i.test(decodeXml(data));
  if (!valid) throw new Error('Image does not match its MIME type');
}

export function validateImages(
  images: ImportImage[],
  limits = { count: MAX_IMPORT_IMAGES, bytes: MAX_IMPORT_IMAGE_BYTES },
): void {
  if (images.length > limits.count) throw new Error('Too many images');
  let total = 0;
  for (const image of images) {
    validateImage(image.mimeType, image.data);
    total += image.data.length;
    if (total > limits.bytes) throw new Error('Images exceed the total size limit');
  }
}

// The existing lesson-content quota covers base64 takeouts and per-asset metadata too.
export function imageStorageBytes(image: ImportImage): number {
  return image.data.length + 1024;
}
