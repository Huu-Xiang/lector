import { describe, expect, it } from 'vitest';
import {
  buildCuratedShelves,
  categoryCounts,
  levelsWithBooks,
  matchesFilters,
  type FilterableBook,
} from './library-filter';

const book = (over: Partial<FilterableBook>): FilterableBook => ({
  title: 'Walden',
  author: 'Thoreau',
  titles: { 'zh-CN': '瓦尔登湖' },
  level: 'C2',
  category: 'nonfiction',
  ...over,
});

const books = [
  book({}),
  book({ title: 'Apology', author: 'Plato', titles: {}, level: 'B2', category: 'philosophy' }),
  book({ title: 'Phaedo', author: 'Plato', titles: {}, level: 'C1', category: 'philosophy' }),
  book({ title: 'Emma', author: 'Austen', titles: {}, level: 'C1', category: 'novel' }),
  book({ title: 'Old', author: 'X', titles: {}, level: 'C1', category: null }),
];

describe('library filters', () => {
  it('combines query, level and category', () => {
    const all = { query: '', level: 'all', category: 'all' } as const;
    expect(books.filter((b) => matchesFilters(b, all))).toHaveLength(5);
    expect(
      books
        .filter((b) => matchesFilters(b, { ...all, category: 'philosophy' }))
        .map((b) => b.title),
    ).toEqual(['Apology', 'Phaedo']);
    expect(
      books
        .filter((b) => matchesFilters(b, { ...all, category: 'philosophy', level: 'C1' }))
        .map((b) => b.title),
    ).toEqual(['Phaedo']);
    expect(books.filter((b) => matchesFilters(b, { ...all, query: '瓦尔登' }))).toHaveLength(1);
  });

  it('counts per category for the chosen level and query, ignoring the category itself', () => {
    expect(categoryCounts(books, { query: '', level: 'all' })).toMatchObject({
      philosophy: 2,
      novel: 1,
      nonfiction: 1,
      stories: 0,
    });
    expect(categoryCounts(books, { query: '', level: 'C1' })).toMatchObject({
      philosophy: 1,
      novel: 1,
      nonfiction: 0,
    });
    expect(categoryCounts(books, { query: 'plato', level: 'all' }).philosophy).toBe(2);
  });

  it('lists the levels that have books in a category', () => {
    expect([...levelsWithBooks(books, 'philosophy')].sort()).toEqual(['B2', 'C1']);
    expect(levelsWithBooks(books, 'all').size).toBe(3);
  });
});

describe('length and curated shelves', () => {
  const filters = { query: '', level: 'all', category: 'all' } as const;
  it.each([0, 8000, 8001, 45000, 45001])(
    'assigns the boundary %i to exactly one length',
    (wordCount) => {
      const b = book({ wordCount });
      expect(matchesFilters(b, filters)).toBe(true);
      expect(matchesFilters(b, { ...filters, length: 'all' })).toBe(true);
      expect(matchesFilters(b, { ...filters, length: 'short' })).toBe(wordCount <= 8000);
      expect(matchesFilters(b, { ...filters, length: 'medium' })).toBe(
        wordCount > 8000 && wordCount <= 45000,
      );
      expect(matchesFilters(b, { ...filters, length: 'long' })).toBe(wordCount > 45000);
    },
  );
  it('combines length with the other filters and category counts', () => {
    const b = book({ wordCount: 8000 });
    expect(matchesFilters(b, { ...filters, length: 'short', query: 'missing' })).toBe(false);
    expect(matchesFilters(b, { ...filters, length: 'short', level: 'A1' })).toBe(false);
    expect(matchesFilters(b, { ...filters, length: 'short', category: 'novel' })).toBe(false);
    expect(categoryCounts([b], { query: '', level: 'all', length: 'long' }).nonfiction).toBe(0);
    expect(matchesFilters(book({}), { ...filters, length: 'short' })).toBe(false);
  });
  const item = (slug: string, over: Partial<FilterableBook> = {}) => ({ ...book(over), slug });
  it('omits empty and single-book shelves', () => {
    expect(buildCuratedShelves([])).toEqual([]);
    expect(buildCuratedShelves([item('one', { level: 'A1', wordCount: 100 })])).toEqual([]);
  });
  it('prioritizes beginner readers, caps shelves, and preserves input order', () => {
    const input = [
      item('novel', { level: 'A1', category: 'novel' }),
      ...Array.from({ length: 10 }, (_, i) =>
        item(`reader-${i}`, { level: 'A2', category: 'reader', wordCount: 200 }),
      ),
    ];
    const before = [...input];
    const shelves = buildCuratedShelves(input);
    expect(shelves.find((s) => s.id === 'beginners')?.books.map((b) => b.slug)).toEqual(
      Array.from({ length: 8 }, (_, i) => `reader-${i}`),
    );
    expect(shelves.find((s) => s.id === 'quick')?.books).toHaveLength(8);
    expect(input).toEqual(before);
  });
  it('selects nonfiction prefixes, positive quick reads, iconic classics and advanced fallback picks', () => {
    const input = [
      item('simple-reader-tech', { category: 'reader', wordCount: 0 }),
      item('openstax-business', { category: 'reader', wordCount: 8000 }),
      item('the-time-machine', { category: 'adventure', level: 'B2' }),
      item('local-novel', { category: 'novel', level: 'C2', wordCount: 8001 }),
      item('local-philosophy', { category: 'philosophy', level: 'C1', wordCount: 100 }),
      item('easy-novel', { category: 'novel', level: 'A1' }),
    ];
    const shelves = buildCuratedShelves(input);
    expect(shelves.find((s) => s.id === 'modern')?.books.map((b) => b.slug)).toEqual([
      'simple-reader-tech',
      'openstax-business',
    ]);
    expect(shelves.find((s) => s.id === 'quick')?.books.map((b) => b.slug)).toEqual([
      'openstax-business',
      'local-philosophy',
    ]);
    expect(shelves.find((s) => s.id === 'classics')?.books.map((b) => b.slug)).toEqual([
      'the-time-machine',
      'local-novel',
      'local-philosophy',
      'easy-novel',
    ]);
  });
});
