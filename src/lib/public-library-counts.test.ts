import { describe, expect, it } from 'vitest';
import { listPublicBooks, publicLibraryCounts, PUBLIC_BOOK_LANGUAGES } from './public-books';

describe('landing library counts', () => {
  it('counts the live catalog and sorts languages by descending count', () => {
    const books = listPublicBooks();
    const counts = publicLibraryCounts();
    expect(counts.map(({ count }) => count)).toEqual(
      counts.map(({ count }) => count).sort((a, b) => b - a),
    );
    expect(counts.reduce((total, { count }) => total + count, 0)).toBe(books.length);
    for (const { language, count } of counts) {
      expect(count).toBe(books.filter((book) => book.language === language).length);
    }
  });

  it('keeps zero counts accurate for an empty catalog', () => {
    expect(publicLibraryCounts([])).toEqual(
      PUBLIC_BOOK_LANGUAGES.map((language) => ({ language, count: 0 })),
    );
  });

  it('updates counts and ordering when a book is added', () => {
    const book = listPublicBooks()[0];
    const books = [{ ...book, language: 'ko' as const }];
    expect(publicLibraryCounts(books)[0]).toEqual({ language: 'ko', count: 1 });
    expect(publicLibraryCounts([...books, ...books])[0]).toEqual({ language: 'ko', count: 2 });
  });
});
