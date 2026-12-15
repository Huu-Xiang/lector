import { bodyLimit } from 'hono/body-limit';
import { randomUUID } from 'crypto';
import { db } from '../db';
import { entitlements, planLimitResponse } from '../lib/entitlements';
import {
  aggregateGrowthCheck,
  growingRowCheck,
  lessonTextBytes,
  collectionMetadataBytes,
} from '../lib/storage-limits';
import { prepareLessonContent, insertImages, imagesStorageBytes } from '../lib/image-assets';
import { resolveLanguage, packForLanguage } from '../lib/active-language';
import { validateOptionalLanguage } from '../lib/persisted-input';
import { segmentWordsFor } from '../lib/segment-words';
import { isTrustedProductOrigin } from '../lib/accounts';
import { Hono, type Context } from 'hono';
import { isIP } from 'net';
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import { htmlToMarkdown, countWords } from '../lib/html-to-markdown';
import { safeFetch, readBodyCapped, SsrfError } from '../lib/safe-fetch';
import { config, type TrustedProxy } from '../lib/config';
import { getCurrentUserId } from '../lib/user';
import { getActiveLanguageConfig } from '../lib/active-language';
import { extractionBurstLimiter, type ExtractionBurstLimiter } from '../lib/rate-limit';
import { extractUrlGate, gateMiddleware } from '../lib/concurrency-gate';

// Cap the fetched page so a hostile/huge response can't exhaust memory.
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024; // 10 MB
// Extracted markdown is posted back through the ordinary lesson JSON route,
// whose API-wide ingress ceiling is 8 MiB. Keep enough headroom for JSON
// escaping plus title/author metadata so a successful extraction is always
// saveable at the transport layer (Free's smaller lesson entitlement remains
// the product boundary).
export const MAX_EXTRACTED_MARKDOWN_BYTES = 3 * 1024 * 1024;

export function extractedMarkdownFitsIngress(markdown: string): boolean {
  return Buffer.byteLength(markdown, 'utf8') <= MAX_EXTRACTED_MARKDOWN_BYTES;
}

export function resolveArxivHtmlUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== 'arxiv.org' || !['https:', 'http:'].includes(parsed.protocol))
      return null;
    const match = parsed.pathname.match(
      /^\/(?:abs|pdf)\/((?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?)(?:\.pdf)?$/i,
    );
    return match ? `https://arxiv.org/html/${match[1]}` : null;
  } catch {
    return null;
  }
}

export function readableClip(html: string, url: string) {
  if (!html.trim()) return null;
  const { document } = parseHTML(html);
  if (!document.documentElement) return null;
  document
    .querySelectorAll('.ltx_page_navbar, .ltx_page_footer, nav, footer')
    .forEach((node) => node.remove());
  const base = document.querySelector('base[href]')?.getAttribute('href');
  let baseUrl = url;
  try {
    if (base) baseUrl = new URL(base, url).href;
  } catch {
    /* Invalid publisher base URL: use the source URL. */
  }
  const article = new Readability(document as unknown as Document).parse();
  return article?.content
    ? {
        title: article.title,
        author: article.byline || null,
        siteName: article.siteName || new URL(url).hostname,
        markdown: htmlToMarkdown(article.content, { baseUrl }),
      }
    : null;
}

interface ExtractUrlRouteDeps {
  rateLimiter: ExtractionBurstLimiter;
  enforceRateLimit: boolean;
  trustedProxy: TrustedProxy;
  fetchPage?: typeof safeFetch;
  readPageBody?: typeof readBodyCapped;
}

function firstValidIp(value: string | undefined): string | null {
  if (!value) return null;
  for (const part of value.split(',')) {
    const candidate = part.trim();
    if (isIP(candidate)) return candidate;
  }
  return null;
}

function clientIp(c: Context, trustedProxy: TrustedProxy): string | null {
  // Never trust generic forwarding headers without a known proxy chain: the
  // leftmost X-Forwarded-For value is client-controlled behind a normal ALB.
  // Cloudflare strips/replaces CF-Connecting-IP before forwarding through a
  // declared Tunnel topology, so that header is authoritative only there.
  if (trustedProxy !== 'cloudflare') return null;
  return firstValidIp(c.req.header('cf-connecting-ip'));
}

export function makeExtractUrlRoutes({
  rateLimiter,
  enforceRateLimit,
  trustedProxy,
  fetchPage = safeFetch,
  readPageBody = readBodyCapped,
}: ExtractUrlRouteDeps): Hono {
  const app = new Hono();

  app.post(
    '/clip',
    bodyLimit({ maxSize: 8 * 1024 * 1024 }),
    gateMiddleware(extractUrlGate),
    async (c) => {
      const userId = getCurrentUserId(c);
      const origin = c.req.header('origin');
      if (
        !c.req.header('Authorization') &&
        !isTrustedProductOrigin(origin) &&
        !(
          /^chrome-extension:\/\/[a-p]{32}$/.test(origin || '') &&
          c.req.header('X-Readfox-Clipper') === '1'
        )
      )
        return c.json({ error: 'Untrusted origin' }, 403);
      if (enforceRateLimit && !rateLimiter.tryConsume(userId, clientIp(c, trustedProxy)))
        return c.json({ error: 'rate_limited' }, 429);
      const body = await c.req.json().catch(() => null);
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        typeof body.url !== 'string' ||
        ['html', 'selectedText', 'title', 'language'].some(
          (key) => body[key] !== undefined && typeof body[key] !== 'string',
        ) ||
        (body.save !== undefined && typeof body.save !== 'boolean') ||
        validateOptionalLanguage(body.language)
      )
        return c.json({ error: 'Invalid clip payload' }, 400);
      let url: URL;
      try {
        url = new URL(body.url);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
          throw new Error();
      } catch {
        return c.json({ error: 'Invalid URL' }, 400);
      }
      const selected = body.selectedText?.trim();
      const article = selected
        ? {
            title: body.title || url.hostname,
            author: null,
            siteName: url.hostname,
            markdown: selected.replace(/[\\`*_{}[\]<>#!|~+-]/g, '\\$&'),
          }
        : readableClip(body.html || '', url.href);
      if (!article?.markdown.trim()) return c.json({ error: 'No readable content' }, 400);
      if (!extractedMarkdownFitsIngress(article.markdown))
        return c.json({ error: 'Article too large' }, 413);
      const title = (body.title?.trim() || article.title || url.hostname).normalize('NFC');
      const language = resolveLanguage(body.language, userId);
      const pack = packForLanguage(language);
      const wordCount = countWords(article.markdown, pack);
      if (!body.save) return c.json({ ...article, title, wordCount, sourceUrl: body.url });
      const collectionId = randomUUID(),
        lessonId = randomUUID();
      const prepared = prepareLessonContent(article.markdown, { userId, collectionId, lessonId });
      const bytes = lessonTextBytes(prepared.markdown, title);
      const author = article.author || article.siteName;
      const now = new Date().toISOString();
      const verdict = entitlements.reserveCount(
        userId,
        [
          { metric: 'maxCollections' },
          { metric: 'maxLessons' },
          ...growingRowCheck(
            'maxCollectionMetadataBytes',
            collectionMetadataBytes({ title, author }),
          ),
          ...growingRowCheck('maxLessonTextBytes', bytes),
          ...aggregateGrowthCheck(
            'maxLessonTextBytesTotal',
            bytes + imagesStorageBytes(prepared.images),
          ),
        ],
        () => {
          db.query(
            'INSERT INTO collections (id,title,author,language,createdAt,lastReadAt,userId) VALUES (?,?,?,?,?,?,?)',
          ).run(collectionId, title, author, language, now, now, userId);
          db.query(
            'INSERT INTO lessons (id,collectionId,title,textContent,wordCount,segmentWords,language,createdAt,lastReadAt,userId) VALUES (?,?,?,?,?,?,?,?,?,?)',
          ).run(
            lessonId,
            collectionId,
            title,
            prepared.markdown,
            countWords(prepared.markdown, pack),
            segmentWordsFor(prepared.markdown, pack),
            language,
            now,
            now,
            userId,
          );
          insertImages(userId, collectionId, lessonId, prepared.images);
        },
      );
      if (!verdict.allowed) return planLimitResponse(c, verdict);
      return c.json({
        ok: true,
        collectionId,
        lessonId,
        title,
        wordCount,
        readUrl: '/read/' + lessonId,
      });
    },
  );

  // POST /api/extract-url — fetch a URL and extract its readable article as markdown.
  app.post('/', gateMiddleware(extractUrlGate), async (c) => {
    const userId = getCurrentUserId(c);
    if (enforceRateLimit && !rateLimiter.tryConsume(userId, clientIp(c, trustedProxy))) {
      c.header('Retry-After', '60');
      return c.json({ error: 'rate_limited', retryAfterSeconds: 60 }, 429);
    }

    try {
      const { url } = await c.req.json();

      if (!url || typeof url !== 'string') {
        return c.json({ error: 'URL is required', code: 'INVALID_URL' }, 400);
      }

      let html: string;
      let finalUrl = url;
      try {
        // safeFetch enforces http(s) + blocks internal/metadata addresses (SSRF)
        // and re-validates every redirect hop. The 15s deadline bounds the whole
        // redirect chain.
        const upgrade = resolveArxivHtmlUrl(url);
        const fetchOptions = {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.5,af;q=0.3',
          },
          signal: AbortSignal.timeout(15000),
          maxRedirects: 5,
        };
        let target = upgrade || url;
        let response: Response;
        try {
          response = await fetchPage(target, fetchOptions);
          if (
            upgrade &&
            (!response.ok ||
              !/text\/html|application\/xhtml/i.test(response.headers.get('content-type') || ''))
          ) {
            await response.body?.cancel();
            throw new Error('No HTML build');
          }
        } catch (error) {
          if (!upgrade) throw error;
          target = upgrade.replace('/html/', '/abs/');
          response = await fetchPage(target, {
            ...fetchOptions,
            signal: AbortSignal.timeout(15000),
          });
        }

        if (!response.ok) {
          return c.json(
            { error: `Could not fetch the page (HTTP ${response.status})`, code: 'FETCH_FAILED' },
            400,
          );
        }

        finalUrl = response.url || target;
        if (upgrade && target === upgrade) finalUrl = upgrade + '/';
        const bytes = await readPageBody(response, MAX_RESPONSE_BYTES);
        // Decode using the declared charset, falling back to UTF-8 for an absent
        // or unrecognised label (TextDecoder throws on an unknown encoding).
        const contentType = response.headers.get('content-type') || '';
        const charset =
          contentType
            .match(/charset=([^;]+)/i)?.[1]
            .trim()
            .toLowerCase() || 'utf-8';
        try {
          html = new TextDecoder(charset).decode(bytes);
        } catch {
          html = new TextDecoder('utf-8').decode(bytes);
        }
      } catch (error) {
        if (error instanceof SsrfError) {
          return c.json({ error: 'Please enter a valid, public URL.', code: 'INVALID_URL' }, 400);
        }
        const message = error instanceof Error ? error.message : 'Unknown error';
        if (message.includes('too large')) {
          return c.json({ error: 'That page is too large to import.', code: 'FETCH_FAILED' }, 400);
        }
        if (message.includes('timeout') || message.includes('aborted')) {
          return c.json(
            { error: 'Request timed out. The page took too long to load.', code: 'FETCH_FAILED' },
            400,
          );
        }
        return c.json(
          { error: 'Could not fetch the page. Check the URL and try again.', code: 'FETCH_FAILED' },
          400,
        );
      }

      const hostname = (() => {
        try {
          return new URL(url).hostname;
        } catch {
          return '';
        }
      })();

      const { document } = parseHTML(html);
      document
        .querySelectorAll('.ltx_page_navbar, .ltx_page_footer')
        .forEach((node) => node.remove());
      const reader = new Readability(document as unknown as Document);
      const article = reader.parse();

      if (!article || !article.content) {
        return c.json(
          { error: 'No readable content found on this page.', code: 'NO_CONTENT' },
          400,
        );
      }

      const baseHref = document.querySelector('base[href]')?.getAttribute('href');
      const baseUrl = baseHref ? new URL(baseHref, finalUrl).href : finalUrl;
      const markdownContent = htmlToMarkdown(article.content, { baseUrl });
      if (!markdownContent.trim()) {
        return c.json(
          { error: 'No readable content found on this page.', code: 'NO_CONTENT' },
          400,
        );
      }
      if (!extractedMarkdownFitsIngress(markdownContent)) {
        return c.json({ error: 'That article is too large to import.', code: 'FETCH_FAILED' }, 400);
      }

      let author = article.byline || null;
      if (!author) {
        const authorMeta = document.querySelector('meta[name="author"]');
        if (authorMeta) {
          author = authorMeta.getAttribute('content');
        }
      }
      if (author) {
        author = author.replace(/^by\s+/i, '').trim();
      }

      return c.json({
        title: article.title || hostname,
        author,
        content: markdownContent,
        siteName: article.siteName || hostname,
        excerpt: article.excerpt || null,
        // Preview count for the import modal: the article is about to become a
        // lesson in the user's active language, so count it as that pack.
        wordCount: countWords(markdownContent, getActiveLanguageConfig(userId)),
      });
    } catch (error) {
      console.error('Error extracting article:', error);
      return c.json(
        { error: 'Failed to extract article content.', code: 'EXTRACTION_FAILED' },
        500,
      );
    }
  });

  return app;
}

export default makeExtractUrlRoutes({
  rateLimiter: extractionBurstLimiter,
  // Existing self-hosters remain unlimited. Managed cloud instances bound
  // network/DOM work even if an attacker rotates accounts or source IPs.
  enforceRateLimit: config.mode === 'cloud',
  trustedProxy: config.trustedProxy,
});
