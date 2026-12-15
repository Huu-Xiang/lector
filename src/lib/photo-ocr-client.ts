import { apiFetch } from './api-base';

export type FigureBox = [number, number, number, number];
export interface PhotoOcrResult {
  title: string;
  markdown: string;
  figures: { id: string; caption: string; box_2d: FigureBox }[];
}

export function loadPageImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('INVALID_IMAGE'));
    image.src = source;
  });
}

function canvasImage(
  image: HTMLImageElement,
  width: number,
  height: number,
  quality: number,
  rect?: number[],
): string {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('INVALID_IMAGE');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  if (rect)
    context.drawImage(image, rect[0], rect[1], rect[2], rect[3], 0, 0, canvas.width, canvas.height);
  else context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const result = canvas.toDataURL('image/jpeg', quality);
  if (!result.startsWith('data:image/jpeg;base64,') || result.length * 0.75 > 2.5 * 1024 * 1024)
    throw new Error('INVALID_IMAGE');
  return result;
}

export async function compressPageImage(file: File): Promise<string> {
  if (!file.type.startsWith('image/') || file.size > 40 * 1024 * 1024)
    throw new Error('INVALID_IMAGE');
  const url = URL.createObjectURL(file);
  try {
    const image = await loadPageImage(url);
    const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
    return canvasImage(image, image.naturalWidth * scale, image.naturalHeight * scale, 0.82);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function figureCropRect(width: number, height: number, box: FigureBox): number[] {
  if (
    box.length !== 4 ||
    !box.every(Number.isFinite) ||
    box[2] <= box[0] ||
    box[3] <= box[1] ||
    width <= 0 ||
    height <= 0
  )
    throw new Error('INVALID_IMAGE');
  const [y1, x1, y2, x2] = [
    Math.max(0, box[0] - 20),
    Math.max(0, box[1] - 20),
    Math.min(1000, box[2] + 20),
    Math.min(1000, box[3] + 20),
  ];
  if (y2 <= y1 || x2 <= x1) throw new Error('INVALID_IMAGE');
  return [
    (x1 * width) / 1000,
    (y1 * height) / 1000,
    ((x2 - x1) * width) / 1000,
    ((y2 - y1) * height) / 1000,
  ];
}

export function cropFigureFromImage(image: HTMLImageElement, box: FigureBox): string {
  const rect = figureCropRect(image.naturalWidth, image.naturalHeight, box);
  return canvasImage(image, rect[2], rect[3], 0.88, rect);
}

const escapeCaption = (text: string) => text.replace(/\s+/g, ' ').replace(/[\\`*_[\]<>]/g, '\\$&');
export function replaceFigurePlaceholders(
  markdown: string,
  croppedMap: Record<string, { url: string; caption: string }>,
): string {
  return markdown.replace(/\[\[FIGURE:([a-zA-Z0-9_-]+)\]\]/g, (placeholder, id: string) => {
    const figure = Object.hasOwn(croppedMap, id) ? croppedMap[id] : undefined;
    if (
      !figure ||
      !/^\/api\/import\/photo-assets\/[0-9a-f-]{36}\.(?:jpg|png|webp)$/.test(figure.url)
    )
      return placeholder;
    const caption = escapeCaption(figure.caption);
    return `\n\n![${caption}](${figure.url})${caption ? `\n\n*${caption}*` : ''}\n\n`;
  });
}

export async function photoRequest<T>(
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await apiFetch(
    `/api/import/${path}`,
    body === undefined
      ? { signal }
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal,
        },
  );
  const value = await response.json();
  if (!response.ok) throw new Error(value.code || 'OCR_FAILED');
  return value as T;
}

export function originalPhotoPages(sourceMeta?: string | null): { page: number; url: string }[] {
  try {
    const meta = JSON.parse(sourceMeta || 'null');
    if (meta?.kind !== 'photo-ocr' || !Array.isArray(meta.originalPages)) return [];
    return meta.originalPages
      .slice(0, 10)
      .filter(
        (p: { page?: unknown; url?: unknown }) =>
          p &&
          Number.isSafeInteger(p.page) &&
          Number(p.page) > 0 &&
          typeof p.url === 'string' &&
          /^\/api\/import\/photo-assets\/[0-9a-f-]{36}\.(jpg|png|webp)$/.test(p.url),
      );
  } catch {
    return [];
  }
}
