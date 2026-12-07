import '../../test-guard';
import { beforeEach, describe, expect, test } from 'bun:test';
import path from 'path';
import { db } from '../../db';
import { readingFeedWarmEnabled, refreshReadingFeed } from './refresh';
import { listReadingFeed, pruneReadingFeed } from './store';
import { READING_FEED_SOURCES } from './sources';

function reset() {
  db.prepare('DELETE FROM reading_feed').run();
}

function wordsText(count: number): string {
  return 'word. '.repeat(count);
}

describe('refreshReadingFeed', () => {
  beforeEach(reset);

  // A fetch stub covering every shape the registered sources request: the
  // Global Voices WordPress REST array, and the MediaWiki random+extracts
  // pair the wiki sources use.
  function makeFakeFetch(
    wpPosts: unknown[],
    mediawikiExtract: Record<string, unknown>,
  ): typeof fetch {
    return (async (url: string | URL) => {
      const path = url.toString();
      if (path.includes('wp-json')) return new Response(JSON.stringify(wpPosts));
      if (path.includes('list=random')) {
        return new Response(JSON.stringify({ query: { random: [{ id: 1 }] } }));
      }
      return new Response(JSON.stringify({ query: { pages: { '1': mediawikiExtract } } }));
    }) as typeof fetch;
  }

  test('stores articles within the word-count window, skips too-short and too-long ones', async () => {
    const source = READING_FEED_SOURCES[0];
    const posts = [
      {
        link: 'https://x/1',
        date: '2026-01-01',
        title: { rendered: 'Too short' },
        content: { rendered: wordsText(10) },
      },
      {
        link: 'https://x/2',
        date: '2026-01-01',
        title: { rendered: 'Just right' },
        content: { rendered: wordsText(300) },
      },
      {
        link: 'https://x/3',
        date: '2026-01-01',
        title: { rendered: 'Too long' },
        content: { rendered: wordsText(5000) },
      },
    ];
    const fakeFetch = makeFakeFetch(posts, {
      title: 'Unused',
      extract: wordsText(300),
      fullurl: 'https://x/unused',
    });

    await refreshReadingFeed(fakeFetch);
    const rows = listReadingFeed(source.language, source.interest);
    const titles = rows.map((r) => r.title);
    expect(titles).toContain('Just right');
    expect(titles).not.toContain('Too short');
    expect(titles).not.toContain('Too long');
  });

  test('re-fetching the same url updates the row instead of duplicating it', async () => {
    let call = 0;
    const fakeFetch = (async (url: string | URL) => {
      const path = url.toString();
      call += 1;
      const title = call <= 1 ? 'First title' : 'Updated title';
      if (path.includes('wp-json')) {
        return new Response(
          JSON.stringify([
            {
              link: 'https://x/same-url',
              date: '2026-01-01',
              title: { rendered: title },
              content: { rendered: wordsText(300) },
            },
          ]),
        );
      }
      if (path.includes('list=random')) {
        return new Response(JSON.stringify({ query: { random: [] } }));
      }
      return new Response(JSON.stringify({ query: { pages: {} } }));
    }) as typeof fetch;

    await refreshReadingFeed(fakeFetch);
    await refreshReadingFeed(fakeFetch);

    const source = READING_FEED_SOURCES[0];
    const rows = listReadingFeed(source.language, source.interest);
    const matching = rows.filter((r) => r.url === 'https://x/same-url');
    expect(matching).toHaveLength(1);
    expect(matching[0].title).toBe('Updated title');
  });

  test('refresh stores all three Spanish topics and updates them without duplicates', async () => {
    const text = 'La niña visita el río. '.repeat(60);
    const fakeFetch = Object.assign(
      async (input: string | URL | Request) => {
        const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
        if (url.pathname.includes('wp-json'))
          return new Response(
            JSON.stringify([
              {
                link: `https://${url.host}/story`,
                date: '2026-12-07T10:00:00Z',
                title: { rendered: 'Una historia' },
                content: { rendered: `<p>${text}</p>` },
              },
            ]),
          );
        if (url.searchParams.get('list') === 'random')
          return new Response(JSON.stringify({ query: { random: [{ id: 1 }] } }));
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                '1': {
                  title: 'El río',
                  extract: text,
                  fullurl: `https://${url.host}/wiki/Rio`,
                },
              },
            },
          }),
        );
      },
      { preconnect: fetch.preconnect },
    ) as typeof fetch;
    await refreshReadingFeed(fakeFetch);
    await refreshReadingFeed(fakeFetch);
    for (const topic of ['news', 'travel', 'science'] as const) {
      const rows = listReadingFeed('es', topic);
      expect(rows).toHaveLength(1);
      expect(rows[0].language).toBe('es');
      expect(rows[0].level).toBe('A2');
      expect(rows[0].wordCount).toBeGreaterThanOrEqual(150);
    }
  });

  test('prune waits for a short write lock held by another connection', async () => {
    const source = READING_FEED_SOURCES[0];
    const dbPath = path.resolve(process.env.DATA_DIR!, 'lector.db');
    const holder = Bun.spawn(
      [
        process.execPath,
        '-e',
        `const { Database } = require('bun:sqlite');
         const conn = new Database(${JSON.stringify(dbPath)});
         conn.exec('BEGIN IMMEDIATE');
         console.log('locked');
         Bun.sleepSync(300);
         conn.exec('COMMIT');`,
      ],
      { stdout: 'pipe' },
    );
    const reader = holder.stdout.getReader();
    const { value } = await reader.read();
    expect(new TextDecoder().decode(value)).toContain('locked');

    expect(() => pruneReadingFeed(source.language, source.interest)).not.toThrow();
    expect(await holder.exited).toBe(0);
  });

  test('readingFeedWarmEnabled defaults to false and requires READING_FEED_WARM=1', () => {
    const prev = process.env.READING_FEED_WARM;
    try {
      delete process.env.READING_FEED_WARM;
      expect(readingFeedWarmEnabled()).toBe(false);
      process.env.READING_FEED_WARM = '0';
      expect(readingFeedWarmEnabled()).toBe(false);
      process.env.READING_FEED_WARM = '1';
      expect(readingFeedWarmEnabled()).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.READING_FEED_WARM;
      else process.env.READING_FEED_WARM = prev;
    }
  });
});
