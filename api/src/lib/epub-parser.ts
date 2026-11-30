import AdmZip from 'adm-zip';
import { decodeXml } from './xml-text';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { htmlToMarkdown, countWords } from './html-to-markdown';
import { normalizeText, type LanguageConfig } from './languages';
import { imageSource } from './html-content';
import { IMAGE_MIME_TYPES, validateImages, type ImportImage } from './image-validation';

export interface EpubChapter {
  title: string;
  markdown: string;
  wordCount: number;
}

export interface ParsedEpub {
  title: string;
  author: string;
  chapters: EpubChapter[];
  images?: ImportImage[];
  coverImageId?: string;
}

const MAX_ENTRIES = 5000;
const MAX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;

function descendants(node: Document | Element, name: string, namespace?: string): Element[] {
  return Array.from(node.getElementsByTagName('*')).filter(
    (element) =>
      element.localName?.toLowerCase() === name &&
      (!namespace || !element.namespaceURI || element.namespaceURI === namespace),
  );
}

const OPF_NAMESPACE = 'http://www.idpf.org/2007/opf';
const DC_NAMESPACE = 'http://purl.org/dc/elements/1.1/';
const CONTAINER_NAMESPACE = 'urn:oasis:names:tc:opendocument:xmlns:container';

function resolveEntryPath(base: string, href: string): string | null {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(href.split('#')[0].split('?')[0]);
  } catch {
    throw new Error('Invalid EPUB URI encoding');
  }
  if (decoded.includes('\0') || decoded.includes('\\')) throw new Error('Invalid EPUB path');
  const resolved = path.posix.normalize(path.posix.join(base, decoded));
  if (resolved.startsWith('../') || resolved.startsWith('/'))
    throw new Error('EPUB path escapes the archive');
  return resolved;
}

export function parseEpub(buffer: Buffer, pack?: LanguageConfig): ParsedEpub {
  const zip = new AdmZip(buffer);
  const entries = zip.getEntries();
  if (entries.length > MAX_ENTRIES) throw new Error('EPUB has too many entries');
  let declaredBytes = 0;
  for (const entry of entries) {
    if (!entry.isDirectory && entry.header.size === 0 && entry.header.compressedSize > 0)
      throw new Error('EPUB has an entry without a declared size');
    declaredBytes += entry.header.size;
    if (declaredBytes > MAX_UNCOMPRESSED_BYTES)
      throw new Error('EPUB content exceeds the size limit');
  }
  const find = (name: string): AdmZip.IZipEntry | undefined => {
    const exact = zip.getEntry(name);
    if (exact) return exact;
    const matches = entries.filter((entry) => entry.entryName.toLowerCase() === name.toLowerCase());
    if (matches.length > 1) throw new Error('Ambiguous EPUB ZIP entry');
    return matches[0];
  };
  const readXml = (entry: AdmZip.IZipEntry, html = false) =>
    new DOMParser({
      onError: (level, message) => {
        if (level !== 'warning') throw new Error(message);
      },
    }).parseFromString(
      decodeXml(entry.getData()),
      html ? 'text/html' : 'application/xml',
    ) as unknown as Document;
  const container = find('META-INF/container.xml');
  if (!container) throw new Error('Could not find container.xml');
  const rootfile = descendants(
    readXml(container),
    'rootfile',
    CONTAINER_NAMESPACE,
  )[0]?.getAttribute('full-path');
  const opfPath = rootfile && resolveEntryPath('.', rootfile);
  const opfEntry = opfPath && find(opfPath);
  if (!opfEntry) throw new Error('Could not find OPF file');
  const opf = readXml(opfEntry);
  const opfDir = path.posix.dirname(opfEntry.entryName);
  const title = normalizeText(
    descendants(opf, 'title', DC_NAMESPACE)[0]?.textContent?.trim() || 'Untitled',
  );
  const author = normalizeText(
    descendants(opf, 'creator', DC_NAMESPACE)[0]?.textContent?.trim() || 'Unknown',
  );
  const manifest = new Map(
    descendants(opf, 'item', OPF_NAMESPACE).map((item) => [item.getAttribute('id'), item]),
  );
  const resolve = (base: string, href: string) => {
    const name = resolveEntryPath(base, href);
    return name ? find(name) : undefined;
  };
  const items = [...manifest.values()];
  const mediaByPath = new Map(
    items.flatMap((item) => {
      const name = resolveEntryPath(opfDir, item.getAttribute('href') ?? '');
      return name ? [[name.toLowerCase(), item.getAttribute('media-type') ?? ''] as const] : [];
    }),
  );
  const images = new Map<string, ImportImage>();
  const mimeFor = (entry: AdmZip.IZipEntry) => {
    const ext = path.posix.extname(entry.entryName).toLowerCase();
    return (
      {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.gif': 'image/gif',
        '.webp': 'image/webp',
        '.svg': 'image/svg+xml',
        '.avif': 'image/avif',
      } as Record<string, string>
    )[ext];
  };
  const addImage = (base: string, src: string, declaredMime?: string): string | null => {
    if (/^https?:\/\//i.test(src) || /^data:/i.test(src)) return src;
    const entry = resolve(base, src);
    if (!entry) return null;
    const mimeType =
      declaredMime || mediaByPath.get(entry.entryName.toLowerCase()) || mimeFor(entry);
    if (!IMAGE_MIME_TYPES.has(mimeType)) return null;
    let image = images.get(entry.entryName);
    if (!image) {
      if (entry.header.size > 5 * 1024 * 1024) throw new Error('Image exceeds the size limit');
      image = { id: randomUUID(), mimeType, data: entry.getData() };
      images.set(entry.entryName, image);
      validateImages([...images.values()]);
    }
    return `/api/assets/${image.id}`;
  };
  const epub2Cover = descendants(opf, 'meta', OPF_NAMESPACE)
    .find((meta) => meta.getAttribute('name') === 'cover')
    ?.getAttribute('content');
  const coverItem =
    items.find((item) => item.getAttribute('properties')?.split(/\s+/).includes('cover-image')) ??
    (epub2Cover ? manifest.get(epub2Cover) : undefined);
  let coverUrl = coverItem?.getAttribute('href')
    ? addImage(
        opfDir,
        coverItem.getAttribute('href')!,
        coverItem.getAttribute('media-type') ?? undefined,
      )
    : null;
  if (!coverUrl) {
    const reference = descendants(opf, 'reference', OPF_NAMESPACE)
      .find((ref) => ref.getAttribute('type') === 'cover')
      ?.getAttribute('href');
    const entry = reference && resolve(opfDir, reference);
    if (entry) {
      const document = readXml(entry, true);
      const image = [...descendants(document, 'img'), ...descendants(document, 'image')][0];
      if (image) coverUrl = addImage(path.posix.dirname(entry.entryName), imageSource(image) ?? '');
    }
  }
  const tocTitles = new Map<string, string>();
  for (const item of items) {
    const ncx = item.getAttribute('media-type') === 'application/x-dtbncx+xml';
    if (!ncx && !item.getAttribute('properties')?.split(/\s+/).includes('nav')) continue;
    const tocEntry = resolve(opfDir, item.getAttribute('href') ?? '');
    if (!tocEntry) continue;
    const toc = readXml(tocEntry, !ncx);
    for (const node of descendants(toc, ncx ? 'navpoint' : 'a')) {
      const href = ncx
        ? descendants(node, 'content')[0]?.getAttribute('src')
        : node.getAttribute('href');
      const label = ncx ? descendants(node, 'text')[0]?.textContent : node.textContent;
      const entry = href && resolve(path.posix.dirname(tocEntry.entryName), href);
      if (entry && label && !tocTitles.has(entry.entryName))
        tocTitles.set(entry.entryName, normalizeText(label.trim()));
    }
  }
  const chapters: EpubChapter[] = [];
  let markdownBytes = 0;
  for (const ref of descendants(opf, 'itemref', OPF_NAMESPACE)) {
    const item = manifest.get(ref.getAttribute('idref'));
    if (!item) continue;
    const entry = resolve(opfDir, item.getAttribute('href') ?? '');
    if (!entry) throw new Error('EPUB spine chapter is missing');
    const document = readXml(entry, true);
    const body = descendants(document, 'body')[0] ?? document.documentElement;
    const markdown = htmlToMarkdown(
      Array.from(body.childNodes)
        .map((node) =>
          new XMLSerializer().serializeToString(
            node as unknown as Parameters<XMLSerializer['serializeToString']>[0],
          ),
        )
        .join(''),
      { resolveImage: (src) => addImage(path.posix.dirname(entry.entryName), src) },
    ).trim();
    if (!markdown || (markdown.length < 10 && !/!\[/.test(markdown))) continue;
    const heading = markdown.match(/^#+\s+(.+)$/m)?.[1];
    const chapterTitle = normalizeText(
      tocTitles.get(entry.entryName) || heading || `Chapter ${chapters.length + 1}`,
    );
    chapters.push({ title: chapterTitle, markdown, wordCount: countWords(markdown, pack) });
    markdownBytes += Buffer.byteLength(markdown);
    if (markdownBytes > MAX_UNCOMPRESSED_BYTES)
      throw new Error('EPUB content exceeds the size limit');
  }
  return {
    title,
    author,
    chapters,
    images: [...images.values()],
    coverImageId: coverUrl?.startsWith('/api/assets/')
      ? coverUrl.slice('/api/assets/'.length)
      : undefined,
  };
}
