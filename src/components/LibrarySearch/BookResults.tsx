import type { Collection } from '@/lib/data-layer';
import CollectionArtwork from '@/components/CollectionCard/CollectionArtwork';
import { AppLink } from '@/lib/app-navigation';

export default function BookResults({ books, label }: { books: Collection[]; label: string }) {
  if (books.length === 0) return null;
  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold">{label}</h2>
      <ul className="space-y-2">
        {books.map((book) => (
          <li key={book.id}>
            <AppLink
              href={book.onlyLessonId ? `/read/${book.onlyLessonId}` : `/collection/${book.id}`}
              data-testid="library-search-book"
              className="panel flex items-center gap-3 p-2 hover:bg-accent/50"
            >
              <div className="h-16 w-12 shrink-0 overflow-hidden rounded bg-muted">
                <CollectionArtwork
                  collection={book}
                  title={book.title}
                  original={null}
                  variant="thumb"
                />
              </div>
              <div className="min-w-0">
                <div className="truncate font-medium">{book.title}</div>
                {book.author && (
                  <div className="truncate text-sm text-muted-foreground">{book.author}</div>
                )}
              </div>
            </AppLink>
          </li>
        ))}
      </ul>
    </section>
  );
}
