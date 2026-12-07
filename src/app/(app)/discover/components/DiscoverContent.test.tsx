import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import type { LibraryBook, ReadingFeedArticle } from '@/lib/data-layer';

const current = vi.hoisted(() => ({
  language: 'en',
  books: [] as LibraryBook[] | null,
  articles: [] as ReadingFeedArticle[],
  section: 'books',
  count: 24,
}));
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: (initial: unknown) => {
      const value = actual.useState(initial);
      if (initial === 'books') return [current.section, value[1]];
      if (initial && typeof initial === 'object' && 'scope' in initial)
        return [{ ...initial, count: current.count }, value[1]];
      return value;
    },
  };
});
vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    [key, ...Object.values(values ?? {})].join(' '),
  useLocale: () => 'en',
  useFormatter: () => ({
    number: (value: number) => value.toLocaleString('en'),
    dateTime: () => '',
  }),
}));
vi.mock('@/utils/hooks', () => ({
  useActiveLanguage: () => ({ code: current.language, name: current.language }),
}));
vi.mock('@/lib/catalog-cache', () => ({
  cachedCatalog: () => current.books,
  loadCatalog: vi.fn(),
}));
vi.mock('@/lib/data-layer', () => ({
  QUERY_SCOPES: {},
  peekReadingFeed: (_language: string, topic: string) => (topic === 'news' ? current.articles : []),
  getSettingCached: vi.fn(),
  getReadingFeedCached: vi.fn(),
  addLibraryBook: vi.fn(),
  addReadingFeedArticle: vi.fn(),
}));
vi.mock('@/lib/native-app', () => ({
  useIsNativeApp: () => false,
  haptic: vi.fn(),
  onNativeRefresh: vi.fn(),
}));
vi.mock('@/lib/tab-scroll', () => ({ useTabScroll: vi.fn() }));
vi.mock('@/lib/use-query-refresh', () => ({ useQueryRefresh: vi.fn() }));
vi.mock('@/lib/article-descriptions', () => ({ useArticleDescriptions: vi.fn(() => ({})) }));
vi.mock('@/lib/show-descriptions', () => ({ useShowDescriptions: () => [true] }));
vi.mock('@/lib/offline/use-asset', () => ({ useOfflineAsset: (url: string) => url }));

import DiscoverContent from './DiscoverContent';
import { useArticleDescriptions } from '@/lib/article-descriptions';

beforeEach(() => {
  current.language = 'en';
  current.section = 'books';
  current.count = 24;
  current.articles = [];
  vi.mocked(useArticleDescriptions).mockClear();
  current.books = Array.from({ length: 4 }, (_, index) => ({
    slug: `book-${index}`,
    title: `Title ${index}`,
    author: 'Writer',
    level: 'B1',
    category: 'novel',
    wordCount: 12345,
    lessonCount: 4,
    sourceName: 'Gutenberg',
    sourceUrl: 'https://example.org',
    license: 'Public domain',
    titles: {},
    blurbs: {},
    added: false,
    cover: { url: `/cover-${index}.webp`, kind: 'book', credit: 'Credit' },
  }));
});

it('renders a shared compact shell and four whole-card cover buttons without a page H1', () => {
  const markup = renderToStaticMarkup(<DiscoverContent />);
  expect(markup).not.toContain('<h1');
  expect(markup).toContain('discover-tab-books');
  expect(markup).toContain('discover-tab-articles');
  expect(markup).toContain('discover-level');
  expect(markup).toContain('free-books-search');
  expect(markup.match(/data-testid="free-book-book-\d"/g)).toHaveLength(4);
  expect(markup.match(/width="140"/g)).toHaveLength(4);
  expect(markup).toContain('12,345');
  expect(markup).not.toContain('free-book-add-');
  expect(markup).not.toContain('Writer');
});

it('keeps book artwork available when a catalog cover is missing', () => {
  current.books![0].cover = null;
  const markup = renderToStaticMarkup(<DiscoverContent />);
  expect(markup).toContain('collection-cover');
  expect(markup).toContain('Title 0');
});

it('shows only Books for an unsupported feed language', () => {
  current.language = 'af';
  expect(renderToStaticMarkup(<DiscoverContent />)).not.toContain('discover-tab-articles');
});

it('distinguishes a loading catalog from a loaded empty catalog', () => {
  current.books = null;
  const loading = renderToStaticMarkup(<DiscoverContent />);
  expect(loading).toContain('aria-busy="true"');
  expect(loading).not.toContain('free-books-no-match');
  current.books = [];
  const empty = renderToStaticMarkup(<DiscoverContent />);
  expect(empty).toContain('aria-busy="false"');
  expect(empty).toContain('free-books-no-match');
});

it('keeps the search input transparent in light and dark themes', () => {
  const markup = renderToStaticMarkup(<DiscoverContent />);
  const search = markup.match(/<input[^>]*data-testid="free-books-search"[^>]*>/)?.[0];
  expect(search).toContain('bg-transparent');
  expect(search).toContain('dark:bg-transparent');
  expect(search).not.toContain('dark:bg-input/30');
});

it('passes only the rendered article page to the summary hook and hides empty topics', () => {
  current.section = 'articles';
  current.language = 'zh';
  current.articles = Array.from({ length: 60 }, (_, index) => ({
    id: `article-${String(index).padStart(2, '0')}`,
    title: `Story ${index}`,
    source: 'Wikivoyage',
    author: null,
    url: 'https://example.org',
    license: 'CC BY-SA',
    licenseUrl: 'https://example.org/license',
    wordCount: 400,
    level: 'B1',
    publishedAt: '2026-12-01',
  }));
  const first = renderToStaticMarkup(<DiscoverContent />);
  expect(first.match(/data-testid="reading-feed-article-/g)).toHaveLength(24);
  expect(first).toContain('loadMore 36');
  expect(first).not.toContain('discover-topic-science');
  expect(vi.mocked(useArticleDescriptions).mock.calls.at(-1)?.[0]).toEqual(
    current.articles.slice(0, 24).map((a) => a.id),
  );
  current.count = 48;
  const second = renderToStaticMarkup(<DiscoverContent />);
  expect(second.match(/data-testid="reading-feed-article-/g)).toHaveLength(48);
  expect(vi.mocked(useArticleDescriptions).mock.calls.at(-1)?.[0]).toEqual(
    current.articles.slice(0, 48).map((a) => a.id),
  );
  current.section = 'books';
  renderToStaticMarkup(<DiscoverContent />);
  expect(vi.mocked(useArticleDescriptions).mock.calls.at(-1)?.[0]).toEqual([]);
});

it('offers daily articles for Spanish learners', () => {
  current.language = 'es';
  expect(renderToStaticMarkup(<DiscoverContent />)).toContain('discover-tab-articles');
});
