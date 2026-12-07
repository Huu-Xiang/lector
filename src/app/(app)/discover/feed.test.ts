import { describe, expect, it } from 'vitest';
import type { ReadingFeedArticle } from '@/lib/data-layer';
import {
  ARTICLE_PAGE_SIZE,
  articlePageCount,
  hasReadingFeed,
  matchesArticle,
  mergeFeed,
} from './feed';
import { matchesFilters } from '@/lib/library-filter';

const article = (id: string, publishedAt = '2026-12-01T09:00:00Z'): ReadingFeedArticle => ({
  id,
  publishedAt,
  title: 'Original title',
  source: 'Global Voices',
  author: null,
  url: 'https://example.org/article',
  license: 'CC BY',
  licenseUrl: 'https://example.org/license',
  wordCount: 400,
  level: 'B1',
});

describe('Discover feed', () => {
  it('merges all topics, deduplicates by id and sorts newest first with stable ties', () => {
    const older = article('old', '2026-11-30T09:00:00Z');
    const newest = article('new');
    expect(mergeFeed([[older, newest], [newest, article('a')], []]).map((item) => item.id)).toEqual(
      ['a', 'new', 'old'],
    );
    expect(mergeFeed([])).toEqual([]);
  });
  it('keeps the newest duplicate by timestamp, including timezone offsets', () => {
    const older = article('same', '2026-12-01T12:00:00+08:00');
    const newer = { ...article('same', '2026-12-01T09:00:00Z'), title: 'Updated' };
    expect(mergeFeed([[older], [newer]])).toEqual([newer]);
  });
  it.each(['en', 'fr', 'zh', 'es'])('supports the existing %s feed', (language) => {
    expect(hasReadingFeed(language)).toBe(true);
  });
  it.each(['af', 'ru'])('does not expose an unsupported %s feed', (language) => {
    expect(hasReadingFeed(language)).toBe(false);
  });
  it('searches original and translated titles, summaries and sources with level intersection', () => {
    const item = article('a');
    const description = { title: '译文标题', summary: 'A quiet science story' };
    for (const query of [' ORIGINAL ', '译文', 'SCIENCE', 'voices', '']) {
      expect(matchesArticle(item, description, query, 'B1')).toBe(true);
      expect(matchesArticle(item, description, query, 'A1')).toBe(false);
    }
    expect(matchesArticle(item, undefined, 'voices', 'all')).toBe(true);
    expect(matchesArticle(item, undefined, 'science', 'all')).toBe(false);
    expect(matchesArticle({ ...item, author: 'Writer' }, undefined, 'writer', 'all')).toBe(true);
  });
  it('does not silently remove book filters during a search or empty intersection', () => {
    const book = {
      title: 'Book',
      titles: { zh: '书名' },
      author: 'Writer',
      level: 'B1',
      category: 'novel',
    };
    expect(matchesFilters(book, { query: '书名', level: 'B1', category: 'novel' })).toBe(true);
    expect(matchesFilters(book, { query: 'book', level: 'A1', category: 'novel' })).toBe(false);
    expect(matchesFilters(book, { query: 'writer', level: 'B1', category: 'children' })).toBe(
      false,
    );
  });
});

it('bounds pages and resets immediately when any filter scope changes', () => {
  const scope = JSON.stringify(['en', 'all', 'all', '', 'articles']);
  const page = { scope, count: ARTICLE_PAGE_SIZE * 2 };
  expect(articlePageCount(page, scope)).toBe(48);
  for (const next of [
    ['fr', 'all', 'all', '', 'articles'],
    ['en', 'B1', 'all', '', 'articles'],
    ['en', 'all', 'travel', '', 'articles'],
    ['en', 'all', 'all', 'science', 'articles'],
  ]) {
    expect(articlePageCount(page, JSON.stringify(next))).toBe(24);
  }
});
