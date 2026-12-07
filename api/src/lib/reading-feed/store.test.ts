import '../../test-guard';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { db } from '../../db';
import { listReadingFeed, MAX_ROWS_BY_INTEREST, pruneReadingFeed } from './store';
import type { FeedLanguage, ReadingInterest } from './types';

function seed(language: FeedLanguage, interest: ReadingInterest, count: number) {
  const insert = db.prepare(
    `INSERT INTO reading_feed
      (id, language, interest, source, title, url, author, license, licenseUrl, publishedAt, text, wordCount, level, fetchedAt)
     VALUES (?, ?, ?, 'test', ?, ?, NULL, 'CC BY-SA', 'https://example.org/license', ?, 'text', 200, 'B1', ?)`,
  );
  db.transaction(() => {
    for (let i = 0; i < count; i += 1) {
      const id = `${language}-${interest}-${i}`;
      const date = new Date(Date.UTC(2026, 0, 1) - i * 1000).toISOString();
      insert.run(id, language, interest, id, `https://example.org/${id}`, date, date);
    }
  })();
}

beforeEach(() => {
  db.prepare('DELETE FROM reading_feed').run();
  db.prepare('DELETE FROM reading_feed_summary').run();
});

afterEach(() => {
  db.prepare("DELETE FROM collections WHERE id = 'reading-feed-en-news-61'").run();
});

describe('reading feed retention', () => {
  for (const [interest, cap] of [
    ['news', 60],
    ['travel', 300],
    ['science', 300],
  ] as const) {
    test(`${interest} keeps exactly the newest ${cap} rows`, () => {
      expect(MAX_ROWS_BY_INTEREST[interest]).toBe(cap);
      seed('en', interest, cap + 2);
      pruneReadingFeed('en', interest);
      expect(listReadingFeed('en', interest).map((row) => row.id)).toEqual(
        Array.from({ length: cap }, (_, i) => `en-${interest}-${i}`),
      );
      pruneReadingFeed('en', interest);
      expect(listReadingFeed('en', interest)).toHaveLength(cap);
    });
  }

  for (const interest of ['travel', 'science'] as const) {
    test(`${interest} retains every article when above 60 but below 300`, () => {
      seed('en', interest, 61);
      pruneReadingFeed('en', interest);
      expect(listReadingFeed('en', interest)).toHaveLength(61);
    });
  }

  test('pruning one bucket leaves other languages and interests intact', () => {
    seed('en', 'news', 62);
    seed('fr', 'news', 62);
    seed('en', 'travel', 302);
    pruneReadingFeed('en', 'news');
    expect(listReadingFeed('en', 'news')).toHaveLength(60);
    expect(listReadingFeed('fr', 'news')).toHaveLength(62);
    expect(listReadingFeed('en', 'travel')).toHaveLength(302);
  });

  test('keeps summaries referenced by the feed or a collection and removes only orphans', () => {
    seed('en', 'news', 62);
    seed('fr', 'science', 1);
    db.prepare(
      `INSERT INTO collections (id, title, createdAt, lastReadAt)
       VALUES ('reading-feed-en-news-61', 'Saved article', '2026-01-01', '2026-01-01')`,
    ).run();
    const summary = db.prepare(
      `INSERT INTO reading_feed_summary (articleId, native, title, summary, createdAt)
       VALUES (?, ?, 'Title', 'Summary', '2026-01-01')`,
    );
    for (const id of ['en-news-0', 'en-news-60', 'en-news-61', 'fr-science-0', 'orphan']) {
      for (const native of ['zh', 'fr']) summary.run(id, native);
    }

    pruneReadingFeed('en', 'news');
    const remaining = db
      .prepare('SELECT articleId, native FROM reading_feed_summary ORDER BY articleId, native')
      .all();
    expect(remaining).toEqual(
      ['en-news-0', 'en-news-61', 'fr-science-0'].flatMap((articleId) =>
        ['fr', 'zh'].map((native) => ({ articleId, native })),
      ),
    );
    expect(listReadingFeed('en', 'news').some((row) => row.id === 'en-news-61')).toBe(false);
  });
});
