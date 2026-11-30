import { DOMParser } from 'linkedom';
import { randomUUID } from 'node:crypto';
import { normalizeText } from './languages';

export function parseMarkup(source: string): Document {
  return new DOMParser().parseFromString(source, 'text/html') as unknown as Document;
}

export function localName(element: Element): string {
  return element.localName.split(':').pop()!.toLowerCase();
}

export function descendants(node: Document | Element, name: string): Element[] {
  return Array.from(node.querySelectorAll('*')).filter((element) => localName(element) === name);
}

export function imageSource(element: Element): string | null {
  const direct =
    element.getAttribute('data-src') ||
    element.getAttribute('src') ||
    element.getAttribute('href') ||
    element.getAttribute('xlink:href');
  if (direct) return direct.trim();
  const srcset = element.getAttribute('srcset') || element.getAttribute('data-srcset');
  return srcset?.trim().split(/\s+/)[0]?.replace(/,$/, '') || null;
}

export function markdownDestination(url: string): string {
  const safe = url.replace(/[<>\r\n]/g, (char) => encodeURIComponent(char));
  return /[\s()]/.test(safe) ? `<${safe}>` : safe;
}

export interface MarkdownOptions {
  resolveImage?: (source: string) => string | null;
  baseUrl?: string;
}

function backtickFence(text: string, minimum: number): string {
  let length = minimum;
  for (const match of text.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
  return '`'.repeat(length);
}

export function richHtmlToMarkdown(html: string, options: MarkdownOptions = {}): string {
  const document = parseMarkup(html);
  const root = document.querySelector('body') ?? document;
  const protectedParts: string[] = [];
  const marker = randomUUID();
  const protect = (value: string) => `${marker}${protectedParts.push(value) - 1}${marker}`;
  const restore = (value: string) =>
    value.replace(
      new RegExp(`${marker}(\\d+)${marker}`, 'g'),
      (_, index) => protectedParts[Number(index)],
    );
  const url = (value: string) => {
    if (!options.baseUrl || /^(?:data:|\/api\/assets\/)/i.test(value)) return value;
    try {
      return new URL(value, options.baseUrl).href;
    } catch {
      return value;
    }
  };
  const renderImage = (element: Element, source: string | null): string => {
    if (!source) return '';
    const resolved = options.resolveImage ? options.resolveImage(source) : url(source);
    if (!resolved) return '';
    const alt = (element.getAttribute('alt') ?? '')
      .replace(/[\\\[\]]/g, '\\$&')
      .replace(/\s+/g, ' ');
    return `![${normalizeText(alt)}](${protect(markdownDestination(resolved))})`;
  };
  const children = (node: Node, depth: number, cell = false): string =>
    Array.from(node.childNodes)
      .map((child) => render(child, depth + 1, cell))
      .join('');
  const render = (node: Node, depth = 0, cell = false): string => {
    if (node.nodeType === 3) return normalizeText(node.textContent ?? '').replace(/\s+/g, ' ');
    if (node.nodeType !== 1) return children(node, depth, cell);
    const element = node as Element;
    const tag = localName(element);
    if (['script', 'style', 'head', 'noscript', 'iframe', 'object'].includes(tag)) return '';
    if (depth > 64) return normalizeText(element.textContent ?? '').replace(/\s+/g, ' ');
    if (tag === 'img' || tag === 'image') return renderImage(element, imageSource(element));
    if (tag === 'picture') {
      const img = descendants(element, 'img')[0];
      const source =
        (img && imageSource(img)) ||
        descendants(element, 'source').map(imageSource).find(Boolean) ||
        null;
      return renderImage(img ?? element, source);
    }
    if (tag === 'pre') {
      const code = element.querySelector('code');
      const content = (code ?? element).textContent ?? '';
      const fence = backtickFence(content, 3);
      const language = code?.getAttribute('class')?.match(/(?:^|\s)language-([\w+-]+)/)?.[1] ?? '';
      return `\n\n${protect(`${fence}${language}\n${content.replace(/\n$/, '')}\n${fence}`)}\n\n`;
    }
    if (tag === 'code') {
      const content = element.textContent ?? '';
      const fence = backtickFence(content, 1);
      return protect(`${fence} ${content} ${fence}`);
    }
    if (tag === 'table') {
      const rows = descendants(element, 'tr').filter((row) => row.closest('table') === element);
      const cells = rows.map((row) =>
        Array.from(row.children).filter((child) => ['td', 'th'].includes(localName(child))),
      );
      const values = cells.map((row) =>
        row.flatMap((td) => {
          const value = restore(children(td, depth, true))
            .trim()
            .replace(/\n+/g, '<br>')
            .replace(/\|/g, '\\|');
          const span = Math.min(100, Math.max(1, Number(td.getAttribute('colspan')) || 1));
          return [value, ...Array.from({ length: span - 1 }, () => '')];
        }),
      );
      const width = values.reduce((largest, row) => Math.max(largest, row.length), 0);
      if (!width) return '';
      const line = (row: string[]) =>
        `| ${Array.from({ length: width }, (_, i) => row[i] ?? '').join(' | ')} |`;
      const hasHeader = cells[0]?.some((td) => localName(td) === 'th');
      const header = hasHeader ? values.shift()! : [];
      return (
        '\n\n' +
        [line(header), line(Array(width).fill('---')), ...values.map(line)].join('\n') +
        '\n\n'
      );
    }
    const content = children(node, depth, cell);
    if (/^h[1-6]$/.test(tag)) return `\n\n${'#'.repeat(Number(tag[1]))} ${content.trim()}\n\n`;
    if (tag === 'br') return cell ? '<br>' : '\n';
    if (tag === 'hr') return '\n\n---\n\n';
    if (tag === 'strong' || tag === 'b' || tag === 'dt')
      return `**${content.trim()}**${tag === 'dt' ? '\n\n' : ''}`;
    if (tag === 'figcaption') return `\n\n*${content.trim()}*\n\n`;
    if (tag === 'em' || tag === 'i') return `*${content.trim()}*`;
    if (tag === 'del' || tag === 's') return `~~${content.trim()}~~`;
    if (tag === 'a') {
      const href = element.getAttribute('href');
      return href ? `[${content}](${protect(markdownDestination(url(href)))})` : content;
    }
    if (tag === 'blockquote') {
      const lines = restore(content.trim().replace(/\n{3,}/g, '\n\n')).split('\n');
      return '\n\n' + protect(lines.map((line) => (line ? `> ${line}` : '>')).join('\n')) + '\n\n';
    }
    if (tag === 'ul' || tag === 'ol') {
      let index = Number(element.getAttribute('start')) || 1;
      const items = Array.from(element.children)
        .filter((child) => localName(child) === 'li')
        .map((li) => {
          const marker = tag === 'ol' ? `${index++}. ` : '- ';
          const lines = restore(
            children(li, depth)
              .trim()
              .replace(/\n{3,}/g, '\n\n'),
          ).split('\n');
          return (
            marker +
            lines.map((line, i) => (i ? ' '.repeat(marker.length) + line : line)).join('\n')
          );
        });
      return '\n' + protect(items.join('\n')) + '\n';
    }
    if (['p', 'div', 'section', 'article', 'figure', 'dl', 'dd'].includes(tag))
      return `\n\n${content.trim()}\n\n`;
    return content;
  };
  return restore(
    children(root, 0)
      .replace(/\n[ \t]+\n/g, '\n\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
  );
}
