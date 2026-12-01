import { useTranslations } from 'next-intl';
import type { BookDownloadState } from '@/lib/offline/download-queue';

export default function DownloadProgress({ state }: { state: BookDownloadState }) {
  const t = useTranslations('library.collection.offline');
  if (state.status !== 'queued' && state.status !== 'downloading' && !state.justFinished)
    return null;
  const percent = state.justFinished
    ? 100
    : state.total > 0
      ? Math.min(99, Math.max(0, (state.done / state.total) * 100))
      : 0;
  return (
    <div
      role="progressbar"
      aria-label={t('download')}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent)}
      data-testid="book-download-progress"
      className={`pointer-events-none absolute inset-x-0 bottom-0 z-10 h-[2.5px] origin-bottom overflow-hidden bg-primary/20 ${state.justFinished ? 'animate-[book-download-finish_1.3s_ease-in_forwards] motion-reduce:animate-none' : ''}`}
    >
      <div
        className="h-full bg-primary transition-[width] duration-300 ease-out motion-reduce:transition-none"
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}
