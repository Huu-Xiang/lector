import { randomUUID } from 'node:crypto';
import { HTTPException } from 'hono/http-exception';
import { fromMarkdown } from 'mdast-util-from-markdown';
import type { Definition, Image, RootContent } from 'mdast';
import { db } from '../db';
import { htmlToMarkdown } from './html-to-markdown';
import { markdownDestination } from './html-content';
import { normalizeText } from './languages';
import {
  imageStorageBytes,
  MAX_IMAGE_BYTES,
  validateImages,
  type ImportImage,
} from './image-validation';

type MarkdownNode = RootContent | ReturnType<typeof fromMarkdown>;
function nodes(markdown: string): MarkdownNode[] {
  const result: MarkdownNode[] = [];
  const stack: MarkdownNode[] = [fromMarkdown(markdown)];
  while (stack.length) {
    const node = stack.pop()!;
    result.push(node);
    if ('children' in node) for (const child of node.children) stack.push(child);
  }
  return result;
}

function replaceNodes(text: string, edits: Array<{ node: MarkdownNode; value: string }>): string {
  for (const { node, value } of edits.sort(
    (a, b) => b.node.position!.start.offset! - a.node.position!.start.offset!,
  )) {
    text =
      text.slice(0, node.position!.start.offset) + value + text.slice(node.position!.end.offset);
  }
  return text;
}

export function normalizeMarkdown(text: string): string {
  const protectedNodes = nodes(text).filter((node) =>
    ['image', 'link', 'definition', 'code', 'inlineCode'].includes(node.type),
  );
  const ranges = protectedNodes
    .map((node) => [node.position!.start.offset!, node.position!.end.offset!] as const)
    .sort((a, b) => a[0] - b[0]);
  let cursor = 0;
  let result = '';
  for (const [start, end] of ranges) {
    if (start < cursor) continue;
    result += normalizeText(text.slice(cursor, start)) + text.slice(start, end);
    cursor = end;
  }
  return result + normalizeText(text.slice(cursor));
}

function decodeDataImage(source: string): Omit<ImportImage, 'id'> {
  const match = /^data:(image\/[\w.+-]+)(?:;charset=[\w-]+)?(;base64)?,([\s\S]*)$/i.exec(source);
  if (!match || match[3].length > MAX_IMAGE_BYTES * 4)
    throw new Error('Invalid or oversized inline image');
  let data: Buffer;
  if (match[2]) {
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(match[3]))
      throw new Error('Invalid base64 image');
    data = Buffer.from(match[3], 'base64');
  } else {
    if (/%(?![\da-f]{2})/i.test(match[3])) throw new Error('Invalid inline image encoding');
    const input = Buffer.from(match[3]);
    const output = Buffer.allocUnsafe(input.length);
    const nibble = (byte: number) => (byte <= 57 ? byte - 48 : (byte | 32) - 87);
    let written = 0;
    for (let index = 0; index < input.length; index++) {
      if (input[index] === 37) {
        output[written++] = nibble(input[index + 1]) * 16 + nibble(input[index + 2]);
        index += 2;
      } else output[written++] = input[index];
    }
    data = output.subarray(0, written);
  }
  return { mimeType: match[1].toLowerCase(), data };
}

export function prepareLessonContent(
  text: string,
  scope?: { userId: string; collectionId: string; lessonId?: string },
): { markdown: string; images: ImportImage[] } {
  let markdown =
    /^\s*(?:<!doctype|<(?:html|body|p|div|table|figure|picture|img|svg|h[1-6]|ul|ol|pre|blockquote)\b)/i.test(
      text,
    )
      ? htmlToMarkdown(text)
      : normalizeMarkdown(text);
  const htmlImages = nodes(markdown).filter(
    (node) => node.type === 'html' && /^\s*<(?:img|picture|svg|table)\b/i.test(node.value),
  );
  markdown = replaceNodes(
    markdown,
    htmlImages.map((node) => ({ node, value: htmlToMarkdown((node as { value: string }).value) })),
  );
  const tree = nodes(markdown);
  const definitions = new Map(
    tree
      .filter((node): node is Definition => node.type === 'definition')
      .map((node) => [node.identifier, node]),
  );
  const targets = new Set<Image | Definition>();
  for (const node of tree) {
    if (node.type === 'image') targets.add(node);
    if (node.type === 'imageReference') {
      const definition = definitions.get(node.identifier);
      if (definition) targets.add(definition);
    }
  }
  const images: ImportImage[] = [];
  const bySource = new Map<string, string>();
  const edits: Array<{ node: Image | Definition; value: string }> = [];
  for (const node of targets) {
    let imported: Omit<ImportImage, 'id'> | undefined;
    if (!/^data:image\//i.test(node.url)) {
      if (!scope || !node.url.startsWith('/api/assets/')) continue;
      const existing = db
        .prepare(
          'SELECT collectionId, lessonId, mimeType, data FROM image_assets WHERE userId = ? AND id = ?',
        )
        .get(scope.userId, node.url.slice('/api/assets/'.length)) as
        | { collectionId: string; lessonId: string | null; mimeType: string; data: Uint8Array }
        | undefined;
      if (
        !existing ||
        (existing.collectionId === scope.collectionId &&
          (!existing.lessonId || existing.lessonId === scope.lessonId))
      )
        continue;
      imported = { mimeType: existing.mimeType, data: Buffer.from(existing.data) };
    }
    let id = bySource.get(node.url);
    if (!id) {
      try {
        id = randomUUID();
        images.push({ id, ...(imported ?? decodeDataImage(node.url)) });
        validateImages(images);
      } catch (error) {
        throw new HTTPException(400, {
          message: error instanceof Error ? error.message : 'Invalid inline image',
        });
      }
      bySource.set(node.url, id);
    }
    const title = node.title ? ` "${node.title.replace(/[\\"]/g, '\\$&')}"` : '';
    const destination = markdownDestination(`/api/assets/${id}`);
    const label = (
      node.type === 'image' ? (node.alt ?? '') : (node.label ?? node.identifier)
    ).replace(/[\\\[\]]/g, '\\$&');
    edits.push({
      node,
      value:
        node.type === 'image'
          ? `![${label}](${destination}${title})`
          : `[${label}]: ${destination}${title}`,
    });
  }
  return { markdown: replaceNodes(markdown, edits), images };
}

export function imagesStorageBytes(images: ImportImage[]): number {
  return images.reduce((total, image) => total + imageStorageBytes(image), 0);
}

export function insertImages(
  userId: string,
  collectionId: string,
  lessonId: string | null,
  images: ImportImage[],
): void {
  const insert = db.prepare(
    'INSERT INTO image_assets (userId, id, collectionId, lessonId, mimeType, data) VALUES (?, ?, ?, ?, ?, ?)',
  );
  for (const image of images)
    insert.run(userId, image.id, collectionId, lessonId, image.mimeType, image.data);
}
