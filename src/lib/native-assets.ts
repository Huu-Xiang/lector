import { apiBase } from './api-base';
import { isLocalNative } from './native-session';
const MAX_BYTES = 5 * 1024 * 1024;
const types = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/svg+xml',
]);
export function privateAssetPath(source: string): string | null {
  try {
    const base = apiBase();
    const url = new URL(source, base);
    if (
      url.origin !== new URL(base).origin ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !/^\/api\/(?:assets|import\/photo-assets)\/[^/]+$/.test(url.pathname)
    )
      return null;
    return url.pathname;
  } catch {
    return null;
  }
}
export function bundledCover(source: string): boolean {
  if (!isLocalNative()) return false;
  try {
    const url = new URL(source, 'capacitor://localhost');
    return (
      url.protocol === 'capacitor:' &&
      url.hostname === 'localhost' &&
      !url.port &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      /^\/library-covers\/[a-zA-Z-]+\/[a-z0-9-]+\.webp$/.test(url.pathname)
    );
  } catch {
    return false;
  }
}
export async function imageBlob(response: Response): Promise<Blob> {
  const type = response.headers.get('Content-Type')?.split(';')[0].trim() ?? '';
  if (
    !response.ok ||
    response.redirected ||
    !types.has(type) ||
    Number(response.headers.get('Content-Length') || 0) > MAX_BYTES
  )
    throw new Error('Invalid image');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing image');
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) throw new Error('Image too large');
      parts.push(new Uint8Array(value));
    }
  } finally {
    await reader.cancel();
  }
  if (!size) throw new Error('Empty image');
  const blob = new Blob(parts, { type });
  const bytes = new Uint8Array(await blob.slice(0, 32).arrayBuffer());
  const ascii = new TextDecoder().decode(bytes);
  let valid = false;
  if (type === 'image/png')
    valid = [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v);
  if (type === 'image/jpeg') valid = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (type === 'image/gif') valid = /^GIF8[79]a/.test(ascii);
  if (type === 'image/webp') valid = ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP';
  if (type === 'image/avif')
    valid = ascii.slice(4, 8) === 'ftyp' && /avif|avis/.test(ascii.slice(8));
  if (type === 'image/svg+xml') {
    const svg = await blob.text();
    valid =
      /^(?:\s|<\?xml[^>]*\?>|<!--[\s\S]*?-->)*<svg[\s>]/i.test(svg) &&
      !/<!DOCTYPE|<!ENTITY|<script|<foreignObject|\son[a-z]+\s*=|(?:href|url)\s*[=(]\s*["']?\s*(?:https?:|\/\/|javascript:)/i.test(
        svg,
      );
  }
  if (!valid) throw new Error('Image does not match MIME type');
  return blob;
}
