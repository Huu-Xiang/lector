import { createHash } from 'crypto';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';

export function photoAssetDirectory(userId: string): string {
  const safeUserId = createHash('sha256').update(userId).digest('hex');
  return join(process.env.DATA_DIR || '../data', 'photo-assets', safeUserId);
}

export function deletePhotoAssets(userId: string): void {
  rmSync(photoAssetDirectory(userId), { recursive: true, force: true });
}

export function validatePhotoSourceMeta(value: unknown, userId: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > 5000)
    throw new Error('Invalid photo source metadata');
  const meta = JSON.parse(value);
  if (
    meta?.kind !== 'photo-ocr' ||
    !Array.isArray(meta.originalPages) ||
    meta.originalPages.length < 1 ||
    meta.originalPages.length > 10
  )
    throw new Error('Invalid photo pages');
  const originalPages = meta.originalPages.map((p: { page: unknown; url: unknown }, i: number) => {
    if (
      !p ||
      p.page !== i + 1 ||
      typeof p.url !== 'string' ||
      !/^\/api\/import\/photo-assets\/[0-9a-f-]{36}\.(jpg|png|webp)$/.test(p.url) ||
      !existsSync(join(photoAssetDirectory(userId), p.url.split('/').pop()!))
    )
      throw new Error('Invalid or unowned photo page');
    return { page: p.page, url: p.url };
  });
  return JSON.stringify({ kind: 'photo-ocr', originalPages });
}
