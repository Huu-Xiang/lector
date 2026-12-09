import { describe, expect, it } from 'vitest';
import type { Collection } from '@/lib/data-layer';
import { matchBooks } from './match-books';

const books = [
  { id: '1', title: 'The Garden', author: 'Jane Smith', groupId: 'g1' },
  { id: '2', title: 'Other', author: 'GARDENER', groupId: null },
  { id: '3', title: 'Garden', author: '', groupId: 'g2' },
] as Collection[];

describe('matchBooks', () => {
  it('matches titles and authors without regard to case', () => {
    expect(matchBooks(books, ' Garden ', '').map((book) => book.id)).toEqual(['1', '2', '3']);
    expect(matchBooks(books, 'SMITH', '').map((book) => book.id)).toEqual(['1']);
    expect(matchBooks(books, '  ', '')).toEqual([]);
  });

  it('restricts matches to the chosen group or ungrouped books', () => {
    expect(matchBooks(books, 'garden', 'g1').map((book) => book.id)).toEqual(['1']);
    expect(matchBooks(books, 'garden', 'ungrouped').map((book) => book.id)).toEqual(['2']);
    expect(matchBooks(books, 'garden', 'missing')).toEqual([]);
  });
});
