import '../test-guard';
import { afterAll, describe, expect, test } from 'bun:test';
import {
  MAX_EXTRACTED_MARKDOWN_BYTES,
  extractedMarkdownFitsIngress,
  makeExtractUrlRoutes,
} from './extract-url';
import type { ExtractionBurstLimiter } from '../lib/rate-limit';

const originalFetch = globalThis.fetch;
const allowAll: ExtractionBurstLimiter = { tryConsume: () => true };

afterAll(() => {
  globalThis.fetch = originalFetch;
});

function appWithFetch(
  fetchPage: NonNullable<Parameters<typeof makeExtractUrlRoutes>[0]['fetchPage']>,
) {
  return makeExtractUrlRoutes({
    rateLimiter: allowAll,
    enforceRateLimit: false,
    trustedProxy: 'none',
    fetchPage,
  });
}

function extract(app: ReturnType<typeof makeExtractUrlRoutes>, url = 'https://1.1.1.1/article') {
  return app.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
}

describe('extract URL burst protection', () => {
  test('rejects before JSON parsing/fetching and keys the request by user and proxy IP', async () => {
    const seen: Array<{ userId: string; ip: string | null }> = [];
    const limiter: ExtractionBurstLimiter = {
      tryConsume(userId, ip) {
        seen.push({ userId, ip });
        return false;
      },
    };
    const app = makeExtractUrlRoutes({
      rateLimiter: limiter,
      enforceRateLimit: true,
      trustedProxy: 'cloudflare',
    });

    // Deliberately invalid JSON: a 429 proves the limiter ran before parsing or
    // any outbound fetch work.
    const response = await app.request('/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '203.0.113.9',
      },
      body: '{',
    });

    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('60');
    expect(await response.json()).toEqual({ error: 'rate_limited', retryAfterSeconds: 60 });
    expect(seen).toEqual([{ userId: 'local', ip: '203.0.113.9' }]);
  });

  test('uses only the explicitly trusted proxy header', async () => {
    const seenIps: Array<string | null> = [];
    const limiter: ExtractionBurstLimiter = {
      tryConsume(_userId, ip) {
        seenIps.push(ip);
        return false;
      },
    };
    const cloudflareApp = makeExtractUrlRoutes({
      rateLimiter: limiter,
      enforceRateLimit: true,
      trustedProxy: 'cloudflare',
    });
    await cloudflareApp.request('/', {
      method: 'POST',
      headers: {
        'CF-Connecting-IP': 'not-an-ip',
        'X-Forwarded-For': '198.51.100.4, 10.0.0.1',
      },
    });
    const untrustedApp = makeExtractUrlRoutes({
      rateLimiter: limiter,
      enforceRateLimit: true,
      trustedProxy: 'none',
    });
    await untrustedApp.request('/', {
      method: 'POST',
      headers: {
        'CF-Connecting-IP': '203.0.113.9',
        'X-Forwarded-For': '198.51.100.4',
      },
    });
    expect(seenIps).toEqual([null, null]);
  });

  test('self-host mode can bypass the managed-service limiter', async () => {
    let calls = 0;
    const limiter: ExtractionBurstLimiter = {
      tryConsume() {
        calls += 1;
        return false;
      },
    };
    const app = makeExtractUrlRoutes({
      rateLimiter: limiter,
      enforceRateLimit: false,
      trustedProxy: 'none',
    });
    const response = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'URL is required', code: 'INVALID_URL' });
    expect(calls).toBe(0);
  });
});

describe('extract URL save boundary', () => {
  test('keeps returned markdown below ordinary lesson-ingress headroom', () => {
    expect(extractedMarkdownFitsIngress('x'.repeat(MAX_EXTRACTED_MARKDOWN_BYTES))).toBe(true);
    expect(extractedMarkdownFitsIngress('x'.repeat(MAX_EXTRACTED_MARKDOWN_BYTES + 1))).toBe(false);
    // Multi-byte text is measured the same way SQLite/request bodies see it.
    expect(extractedMarkdownFitsIngress('é'.repeat(MAX_EXTRACTED_MARKDOWN_BYTES / 2))).toBe(true);
    expect(extractedMarkdownFitsIngress('é'.repeat(MAX_EXTRACTED_MARKDOWN_BYTES / 2 + 1))).toBe(
      false,
    );
  });
});

describe('extract URL fetch and readability boundaries', () => {
  test('rejects a private literal before making an outbound request', async () => {
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error('private targets must never be fetched');
    }) as unknown as typeof fetch;
    const app = makeExtractUrlRoutes({
      rateLimiter: allowAll,
      enforceRateLimit: false,
      trustedProxy: 'none',
    });

    const response = await extract(app, 'http://127.0.0.1/private');

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: 'Please enter a valid, public URL.',
      code: 'INVALID_URL',
    });
    expect(fetchCalls).toBe(0);
  });

  test('maps upstream HTTP and timeout failures without exposing a provider exception', async () => {
    const upstream = appWithFetch(async () => new Response('down', { status: 503 }));
    const failed = await extract(upstream);
    expect(failed.status).toBe(400);
    expect(await failed.json()).toEqual({
      error: 'Could not fetch the page (HTTP 503)',
      code: 'FETCH_FAILED',
    });

    const timedOut = appWithFetch(async () => {
      throw new DOMException('Request timeout', 'TimeoutError');
    });
    const timeout = await extract(timedOut);
    expect(timeout.status).toBe(400);
    expect(await timeout.json()).toEqual({
      error: 'Request timed out. The page took too long to load.',
      code: 'FETCH_FAILED',
    });
  });

  test('rejects a fetched body above the cap', async () => {
    const app = appWithFetch(
      async () =>
        new Response(new Uint8Array(10 * 1024 * 1024 + 1), {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }),
    );

    const response = await extract(app);

    expect(response.status).toBe(400);
    // readBodyCapped currently shares SsrfError with unsafe-URL validation, so
    // this lands on INVALID_URL. The boundary itself is the assertion here;
    // correcting that error classification is a separate behavior fix.
    expect(await response.json()).toEqual({
      error: 'Please enter a valid, public URL.',
      code: 'INVALID_URL',
    });
  });

  test('returns NO_CONTENT for an unreadable page', async () => {
    const app = appWithFetch(
      async () =>
        new Response('<html><head><title>Empty</title></head><body></body></html>', {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }),
    );

    const response = await extract(app);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: 'No readable content found on this page.',
      code: 'NO_CONTENT',
    });
  });

  test('extracts readable HTML with title, author, markdown, and word count', async () => {
    const app = appWithFetch(
      async () =>
        new Response(
          `<!doctype html><html><head><title>Readable test</title><meta name="author" content="By Ada"></head><body><article><h1>A useful article</h1><p>${'Readable sentence. '.repeat(40)}</p></article></body></html>`,
          { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
        ),
    );

    const response = await extract(app);
    const body = (await response.json()) as {
      title: string;
      author: string;
      content: string;
      wordCount: number;
    };

    expect(response.status).toBe(200);
    expect(body.title).toBe('Readable test');
    expect(body.author).toBe('Ada');
    expect(body.content).toContain('Readable sentence.');
    expect(body.wordCount).toBeGreaterThan(40);
  });
});

describe('rich article extraction', () => {
  test('resolves image URLs against the final response URL and retains tables', async () => {
    const response = new Response(
      `<html><head><title>Guide</title></head><body><article><h1>Guide</h1><p>${'This is a sufficiently long article about reading, books and daily learning. '.repeat(20)}</p><figure><img src='../images/book%20one.png' alt='Book'><figcaption>A book</figcaption></figure><table><tr><th>Day</th><th>Minutes</th></tr><tr><td>Monday</td><td>12</td></tr></table></article></body></html>`,
      { headers: { 'Content-Type': 'text/html' } },
    );
    Object.defineProperty(response, 'url', { value: 'https://example.org/redirected/article' });
    const result = await extract(appWithFetch(async () => response));
    expect(result.status).toBe(200);
    const body = await result.json();
    expect(body.content).toContain('https://example.org/images/book%20one.png');
    expect(body.content).toContain('| Day | Minutes |');
    expect(body.content).toContain('| Monday | 12 |');
  });
});

import { resolveArxivHtmlUrl } from './extract-url';
import { db } from '../db';
import { entitlements } from '../lib/entitlements';
import { spyOn } from 'bun:test';
const paperHtml = `<html><head><title>Paper title</title></head><body><nav class="ltx_page_navbar">Navigation junk</nav><article><h1>Paper title</h1>${'<p>This scientific paper explains experiments and methods with enough readable prose to extract the full article accurately.</p>'.repeat(15)}<img src="figure.png"></article></body></html>`;
function clip(body: object, headers = {}) {
  return appWithFetch(async () => {
    throw new Error('Clip must not fetch');
  }).request('/clip', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}
describe('arXiv upgrade', () => {
  test('recognizes modern, versioned and legacy IDs without trusting lookalikes', () => {
    for (const path of ['abs/2501.12345v2', 'pdf/2501.12345v2.pdf', 'abs/hep-th/9901001'])
      expect(resolveArxivHtmlUrl('https://arxiv.org/' + path)).toContain('/html/');
    expect(resolveArxivHtmlUrl('https://arxiv.org.evil/abs/2501.12345')).toBeNull();
  });
  for (const path of ['abs/2501.12345v2', 'pdf/2501.12345v2.pdf'])
    test(path + ' fetches full HTML and resolves images', async () => {
      const seen: string[] = [];
      const app = appWithFetch(async (url) => {
        seen.push(String(url));
        return new Response(paperHtml, { headers: { 'content-type': 'text/html' } });
      });
      const response = await extract(app, 'https://arxiv.org/' + path);
      expect(response.status).toBe(200);
      expect(seen).toEqual(['https://arxiv.org/html/2501.12345v2']);
      const result = await response.json();
      expect(result.content).toContain('https://arxiv.org/html/2501.12345v2/figure.png');
      expect(result.content).not.toContain('Navigation junk');
    });
  test('404 falls back to abstract even for PDF input', async () => {
    const seen: string[] = [];
    const app = appWithFetch(async (url) => {
      seen.push(String(url));
      return seen.length === 1 ? new Response('', { status: 404 }) : new Response(paperHtml);
    });
    expect((await extract(app, 'https://arxiv.org/pdf/hep-th/9901001.pdf')).status).toBe(200);
    expect(seen).toEqual([
      'https://arxiv.org/html/hep-th/9901001',
      'https://arxiv.org/abs/hep-th/9901001',
    ]);
  });
});
describe('browser clipping', () => {
  test('HTML preview resolves images without fetching', async () => {
    const response = await clip({ url: 'https://example.com/article/', html: paperHtml });
    expect(response.status).toBe(200);
    expect((await response.json()).markdown).toContain('https://example.com/article/figure.png');
  });
  test('selection takes precedence and remains literal text', async () => {
    const response = await clip({
      url: 'https://example.com',
      selectedText: '<script>hello</script>',
      html: paperHtml,
    });
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.markdown).toContain('hello');
    expect(result.markdown).not.toContain('experiments');
  });
  test('saves a private collection and owned lesson', async () => {
    const response = await clip({
      url: 'https://example.com',
      title: 'Clipped',
      selectedText: 'Some readable study words.',
      language: 'en',
      save: true,
    });
    expect(response.status).toBe(200);
    const result = await response.json();
    try {
      expect(result.readUrl).toBe('/read/' + result.lessonId);
      expect(
        db.query('SELECT userId, language FROM collections WHERE id = ?').get(result.collectionId),
      ).toEqual({ userId: 'local', language: 'en' });
      expect(
        db.query('SELECT collectionId FROM lessons WHERE id = ?').get(result.lessonId),
      ).toEqual({ collectionId: result.collectionId });
    } finally {
      db.query('DELETE FROM lessons WHERE id = ?').run(result.lessonId);
      db.query('DELETE FROM collections WHERE id = ?').run(result.collectionId);
    }
  });
  test('enforces plan limits without leaving a collection', async () => {
    const before = db.query('SELECT count(*) n FROM collections').get();
    const reserve = spyOn(entitlements, 'reserveCount').mockReturnValue({
      allowed: false,
      metric: 'maxCollections',
      limit: 0,
      used: 0,
      plan: 'free',
    } as never);
    try {
      const response = await clip({
        url: 'https://example.com',
        selectedText: 'Study words.',
        save: true,
      });
      expect(response.status).toBe(429);
      const checks = reserve.mock.calls[0][1];
      for (const metric of [
        'maxCollections',
        'maxLessons',
        'maxCollectionMetadataBytes',
        'maxLessonTextBytes',
        'maxLessonTextBytesTotal',
      ])
        expect(checks.some((check) => check.metric === metric)).toBe(true);
      expect(db.query('SELECT count(*) n FROM collections').get()).toEqual(before);
    } finally {
      reserve.mockRestore();
    }
  });
  test('rejects invalid input, empty content and untrusted web origins', async () => {
    expect((await clip({ url: 'file:///secret', selectedText: 'hello' })).status).toBe(400);
    expect((await clip({ url: 'https://example.com', html: '' })).status).toBe(400);
    expect(
      (
        await clip(
          { url: 'https://example.com', selectedText: 'hi' },
          { Origin: 'https://evil.com', 'X-Readfox-Clipper': '1' },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await clip(
          { url: 'https://example.com', selectedText: 'hi' },
          { Origin: 'chrome-extension://' + 'a'.repeat(32), 'X-Readfox-Clipper': '1' },
        )
      ).status,
    ).toBe(200);
  });
});

import { Hono } from 'hono';
import { nativeCors } from '../lib/native-cors';
test('extension CORS is credentialed only for the clipping endpoint', async () => {
  const app = new Hono();
  app.use('*', nativeCors(['https://readfox.app']));
  app.post('/api/extract-url/clip', (c) => c.json({ ok: true }));
  for (const [path, origin, allowed] of [
    ['/api/extract-url/clip', 'chrome-extension://' + 'a'.repeat(32), true],
    ['/api/collections', 'chrome-extension://' + 'a'.repeat(32), false],
    ['/api/extract-url/clip', 'https://evil.com', false],
  ] as const) {
    const response = await app.request(path, {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type,X-Readfox-Clipper',
      },
    });
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(allowed ? origin : null);
    if (allowed) expect(response.headers.get('Access-Control-Allow-Credentials')).toBe('true');
  }
});
test('clip rejects payloads above 8 MiB before parsing', async () => {
  expect(
    (await clip({ url: 'https://example.com', selectedText: 'a'.repeat(8 * 1024 * 1024) })).status,
  ).toBe(413);
});
