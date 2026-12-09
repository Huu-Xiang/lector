import type { Collection } from '@/lib/data-layer';

export function matchBooks(collections: Collection[], query: string, scope: string): Collection[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  return collections.filter(
    (book) =>
      (scope === '' || (scope === 'ungrouped' ? !book.groupId : book.groupId === scope)) &&
      (book.title.toLowerCase().includes(needle) ||
        (book.author ?? '').toLowerCase().includes(needle)),
  );
}
