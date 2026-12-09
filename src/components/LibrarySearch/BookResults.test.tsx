import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Collection } from '@/lib/data-layer';

vi.mock('@/components/CollectionCard/CollectionArtwork', () => ({
  default: () => <span>cover</span>,
}));
vi.mock('@/lib/app-navigation', () => ({
  AppLink: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
import BookResults from './BookResults';

describe('BookResults', () => {
  it('renders titles, authors, covers and the correct destination', () => {
    const books = [
      { id: 'one', title: 'Single', author: 'Writer', onlyLessonId: 'lesson' },
      { id: 'two', title: 'Chapters', author: 'Author' },
    ] as Collection[];
    const html = renderToStaticMarkup(<BookResults books={books} label="Books" />);
    expect(html).toContain('Books');
    expect(html).toContain('Writer');
    expect(html).toContain('cover');
    expect(html).toContain('href="/read/lesson"');
    expect(html).toContain('href="/collection/two"');
  });
  it('renders nothing without matches', () => {
    expect(renderToStaticMarkup(<BookResults books={[]} label="Books" />)).toBe('');
  });
});
