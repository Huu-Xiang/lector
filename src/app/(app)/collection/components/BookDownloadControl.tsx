'use client';

import { Check, Download, LoaderCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import type { Collection } from '@/types';
import { enqueueBookDownload, removeBookDownload } from '@/lib/offline/download-queue';
import { useBookDownload } from '@/lib/offline/use-book-download';

export default function BookDownloadControl({ collection }: { collection: Collection }) {
  const t = useTranslations('library.collection.offline');
  const { state, userId, language } = useBookDownload(collection, { hydrate: true });
  const busy =
    state.status === 'queued' || state.status === 'downloading' || state.status === 'removing';
  async function activate() {
    if (!userId || busy) return;
    try {
      if (state.status === 'downloaded') await removeBookDownload({ ...collection, language });
      else await enqueueBookDownload({ ...collection, language });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) toast.error(t('failed'));
    }
  }

  return (
    <Button
      variant="ghost"
      className="min-h-11 max-w-full gap-2 text-sm"
      disabled={!userId || busy || (collection.lessonCount === 0 && state.status !== 'downloaded')}
      onClick={() => void activate()}
      data-testid="book-download"
      aria-busy={busy}
    >
      {busy ? (
        <LoaderCircle className="size-4 shrink-0 animate-spin" aria-hidden />
      ) : state.status === 'downloaded' ? (
        <Check className="size-4 shrink-0" aria-hidden />
      ) : (
        <Download className="size-4 shrink-0" aria-hidden />
      )}
      <span className="whitespace-normal" role="status">
        {state.status === 'downloading' || state.status === 'queued'
          ? t('downloading', { done: state.done, total: state.total })
          : state.status === 'downloaded' || state.status === 'removing'
            ? t('downloaded')
            : t('download')}
      </span>
    </Button>
  );
}
