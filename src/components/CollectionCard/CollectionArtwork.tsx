import { useOfflineAsset } from '@/lib/offline/use-asset';
import { useTranslations } from 'next-intl';
import CollectionCover from '@/components/CollectionCover';
import type { Collection } from '@/lib/data-layer';

export default function CollectionArtwork({
  collection,
  title,
  original,
  variant = 'card',
}: {
  collection: Collection;
  title: string;
  original: string | null;
  variant?: 'card' | 'thumb';
}) {
  const t = useTranslations('library.card');
  const cover = useOfflineAsset(collection.coverUrl);

  if (collection.coverUrl && collection.coverKind !== 'art') {
    return (
      <img
        src={cover}
        alt={t('coverAlt', { title })}
        loading="lazy"
        className="h-full w-full object-cover"
      />
    );
  }

  return (
    <CollectionCover
      seed={collection.id}
      title={original ?? title}
      author={collection.author}
      article={Boolean(collection.onlyLessonId)}
      artUrl={collection.coverKind === 'art' && collection.coverUrl ? cover : undefined}
      variant={variant}
    />
  );
}
