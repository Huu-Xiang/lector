'use client';

import { Clock, Ellipsis } from 'lucide-react';
import { AppLink as Link } from '@/lib/app-navigation';
import { useAppRouter as useRouter } from '@/lib/app-navigation';
import { prefetchCollection } from '@/lib/reading-prefetch';
import { useTranslations } from 'next-intl';
import CollectionArtwork from './CollectionArtwork';
import type { Collection } from '@/lib/data-layer';
import { useCollectionDisplay } from '@/lib/library-titles';
import { useBookDownload } from '@/lib/offline/use-book-download';
import { useLibraryView } from '@/lib/library-view';
import { useShowDescriptions } from '@/lib/show-descriptions';

interface CollectionCardProps {
  collection: Collection;
  minimal?: boolean;
}

export default function CollectionCard({ collection, minimal = false }: CollectionCardProps) {
  const t = useTranslations('library.card');
  const router = useRouter();
  const warm = () => {
    router.prefetch(href);
    void prefetchCollection(collection);
  };
  const { title, original, description } = useCollectionDisplay(collection);
  const [showDescriptions] = useShowDescriptions();
  const [view] = useLibraryView();
  const { state: download } = useBookDownload(collection);
  const downloading =
    download.status === 'queued' || download.status === 'downloading' || download.justFinished;
  const progressPercent = Math.round(collection.avgProgress || 0);
  const article = Boolean(collection.onlyLessonId);
  const detailsHref = `/collection/${collection.id}`;
  // A collection of one lesson opens that lesson; its page stays one tap away for edits.
  const href = collection.onlyLessonId ? `/read/${collection.onlyLessonId}` : detailsHref;
  const lastRead = collection.lastReadAt
    ? formatLastRead(collection.lastReadAt, t)
    : t('notStarted');

  const ownCover = collection.coverUrl && collection.coverKind !== 'art';
  const details = article && (
    <Link
      href={detailsHref}
      aria-label={t('details', { title })}
      title={t('details', { title })}
      data-testid="collection-details"
      className="absolute top-0 right-0 flex size-11 items-start justify-end p-1.5 text-muted-foreground transition-opacity hover:text-foreground sm:top-2 sm:right-2 sm:size-8 sm:items-center sm:justify-center sm:rounded-md sm:bg-card/90 sm:p-0 sm:opacity-70 sm:shadow-sm sm:group-hover:opacity-100 sm:before:absolute sm:before:-inset-1.5 sm:focus-visible:opacity-100"
    >
      <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-card/90 shadow-xs ring-1 ring-border/40 sm:contents">
        <Ellipsis className="size-4" aria-hidden="true" />
      </span>
    </Link>
  );

  if (view === 'list' && !minimal) {
    return (
      <div className="group relative">
        <Link
          href={href}
          onPointerDown={warm}
          onTouchStart={warm}
          data-testid="collection-row"
          className="flex items-stretch gap-4 overflow-hidden rounded-xl border border-border bg-card p-3 transition-shadow hover:shadow-lg"
        >
          <div className="relative aspect-[3/4] w-14 shrink-0 self-start overflow-hidden rounded-md bg-muted sm:w-16">
            <CollectionArtwork
              collection={collection}
              title={title}
              original={original}
              variant="thumb"
            />
          </div>
          <div className={`flex min-w-0 flex-1 flex-col ${article ? 'pr-10' : ''}`}>
            <h3 className="line-clamp-2 text-base font-semibold text-foreground">{title}</h3>
            {original && <p className="line-clamp-1 text-xs text-muted-foreground">{original}</p>}
            {collection.author && (
              <p className="native-subtitle truncate text-sm text-muted-foreground">
                {collection.author}
              </p>
            )}
            {showDescriptions && description && (
              <p
                className="mt-1 line-clamp-2 text-xs text-muted-foreground"
                data-testid="collection-description"
              >
                {description}
              </p>
            )}
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                {lastRead}
              </span>
              {collection.lessonCount > 1 && (
                <span>{t('lessons', { count: collection.lessonCount })}</span>
              )}
              {progressPercent > 0 && <span>{t('complete', { percent: progressPercent })}</span>}
            </div>
            {progressPercent > 0 && (
              <div className="mt-1.5 h-1 w-full max-w-xs overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            )}
          </div>
        </Link>
        {details}
      </div>
    );
  }

  return (
    <div className="group relative h-full">
      <Link
        href={href}
        onPointerDown={warm}
        onTouchStart={warm}
        data-testid="collection-card"
        className="library-cover-card flex h-full flex-col overflow-hidden rounded-xl border border-border bg-card transition-shadow hover:shadow-lg max-sm:rounded-none max-sm:border-0 max-sm:bg-transparent max-sm:hover:shadow-none"
      >
        <div className="library-cover-art relative aspect-[3/4] w-full overflow-hidden bg-muted max-sm:rounded-lg max-sm:shadow-sm max-sm:ring-1 max-sm:ring-border/60">
          <CollectionArtwork collection={collection} title={title} original={original} />
          {!downloading && progressPercent > 0 && (
            <div className="absolute inset-x-0 bottom-0 h-1 bg-black/20">
              <div className="h-full bg-primary" style={{ width: `${progressPercent}%` }} />
            </div>
          )}
        </div>

        <div className="library-cover-caption flex flex-1 flex-col px-0.5 pt-1.5 sm:p-3">
          <h3 className="line-clamp-2 text-xs leading-snug font-semibold text-foreground sm:text-sm">
            {title}
          </h3>
          {ownCover && original && (
            <p className="line-clamp-1 text-xs text-muted-foreground max-sm:hidden">{original}</p>
          )}
          {collection.author && (
            <p className="mt-0.5 truncate text-xs text-muted-foreground max-sm:hidden">
              {collection.author}
            </p>
          )}
          {showDescriptions && description && (
            <p
              className="mt-1.5 line-clamp-3 text-xs text-muted-foreground max-sm:hidden"
              data-testid="collection-description"
            >
              {description}
            </p>
          )}
          {!minimal && (
            <div className="library-cover-meta mt-auto flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 pt-2 text-xs text-muted-foreground max-sm:hidden">
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                {lastRead}
              </span>
              {progressPercent > 0 ? (
                <span>{t('complete', { percent: progressPercent })}</span>
              ) : (
                collection.lessonCount > 1 && (
                  <span>{t('lessons', { count: collection.lessonCount })}</span>
                )
              )}
            </div>
          )}
        </div>
      </Link>
      {details}
    </div>
  );
}

function formatLastRead(dateStr: string, t: ReturnType<typeof useTranslations>): string {
  const now = new Date();
  const date = new Date(dateStr);
  const diff = now.getTime() - date.getTime();
  const days = Math.floor(diff / (1000 * 60 * 60 * 24));

  if (days === 0) return t('today');
  if (days === 1) return t('yesterday');
  if (days < 7) return t('daysAgo', { count: days });
  if (days < 30) return t('weeksAgo', { count: Math.floor(days / 7) });
  return t('monthsAgo', { count: Math.floor(days / 30) });
}
