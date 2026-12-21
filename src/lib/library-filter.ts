export const LIBRARY_CATEGORIES = [
  'novel',
  'adventure',
  'children',
  'stories',
  'poetry',
  'philosophy',
  'nonfiction',
  'reader',
] as const;
export type LibraryCategory = (typeof LIBRARY_CATEGORIES)[number];

export interface FilterableBook {
  wordCount?: number;
  title: string;
  author: string;
  titles: Record<string, string>;
  level: string;
  category: string | null;
}

export function matchesQuery(book: FilterableBook, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  return [book.title, book.author, ...Object.values(book.titles)].some((text) =>
    text.toLocaleLowerCase().includes(needle),
  );
}

export const LIBRARY_LENGTHS = ['all', 'short', 'medium', 'long'] as const;
export type LibraryLength = (typeof LIBRARY_LENGTHS)[number];

export function matchesFilters(
  book: FilterableBook,
  filters: {
    query: string;
    level: string | 'all';
    category: LibraryCategory | 'all';
    length?: LibraryLength;
  },
): boolean {
  return (
    matchesQuery(book, filters.query) &&
    (filters.level === 'all' || book.level === filters.level) &&
    (filters.category === 'all' || book.category === filters.category) &&
    (!filters.length ||
      filters.length === 'all' ||
      (book.wordCount !== undefined &&
        (filters.length === 'short'
          ? book.wordCount <= 8000
          : filters.length === 'medium'
            ? book.wordCount > 8000 && book.wordCount <= 45000
            : book.wordCount > 45000)))
  );
}

/** Books per category among those matching the query and level; the category itself is not applied. */
export function categoryCounts(
  books: FilterableBook[],
  filters: { query: string; level: string | 'all'; length?: LibraryLength },
): Record<LibraryCategory, number> {
  const counts = Object.fromEntries(LIBRARY_CATEGORIES.map((c) => [c, 0])) as Record<
    LibraryCategory,
    number
  >;
  for (const book of books) {
    if (!matchesFilters(book, { ...filters, category: 'all' })) continue;
    const category = book.category as LibraryCategory | null;
    if (category && category in counts) counts[category] += 1;
  }
  return counts;
}

/** Levels that have at least one book in the given category. */
export function levelsWithBooks(
  books: FilterableBook[],
  category: LibraryCategory | 'all',
): Set<string> {
  return new Set(
    books.filter((b) => category === 'all' || b.category === category).map((b) => b.level),
  );
}

export function buildCuratedShelves<T extends FilterableBook & { slug: string }>(books: T[]) {
  const iconic = [
    'the-great-gatsby',
    'mrs-dalloway',
    'to-the-lighthouse',
    'dubliners',
    'the-time-machine',
    'the-war-of-the-worlds',
    'the-island-of-doctor-moreau',
    'the-lost-world',
    'meditations',
    'the-art-of-war',
    'short-fiction-fitzgerald',
    'short-fiction-lovecraft',
  ];
  const rank = (book: T) => ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].indexOf(book.level);
  const shelves = [
    {
      id: 'beginners',
      books: books
        .filter((b) => ['A1', 'A2'].includes(b.level))
        .sort(
          (a, b) =>
            Number(['reader', 'children', 'stories'].includes(b.category ?? '')) -
            Number(['reader', 'children', 'stories'].includes(a.category ?? '')),
        ),
    },
    {
      id: 'modern',
      books: books.filter(
        (b) =>
          b.category === 'nonfiction' ||
          ['openstax-', 'simple-reader-', 'short-reads-', 'lectures-courtes-'].some((prefix) =>
            b.slug.startsWith(prefix),
          ),
      ),
    },
    { id: 'quick', books: books.filter((b) => (b.wordCount ?? 0) > 0 && b.wordCount! <= 8000) },
    {
      id: 'classics',
      books: books
        .filter(
          (b) =>
            ['philosophy', 'adventure', 'novel', 'stories'].includes(b.category ?? '') &&
            (iconic.includes(b.slug) || ['philosophy', 'novel'].includes(b.category ?? '')),
        )
        .sort(
          (a, b) =>
            Number(iconic.includes(b.slug)) - Number(iconic.includes(a.slug)) || rank(b) - rank(a),
        ),
    },
  ];
  return shelves
    .map((shelf) => ({ ...shelf, books: shelf.books.slice(0, 8) }))
    .filter((shelf) => shelf.books.length >= 2);
}
