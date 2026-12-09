'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Headphones } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { AppLink as Link } from '@/lib/app-navigation';
import { apiFetch } from '@/lib/api-base';
import { lessonAudioUrl } from '@/lib/data-layer';
import { useNativeMediaSource } from '@/lib/use-native-media-source';
import { Button } from '@/components/ui/button';
import type { LessonSummary } from '@/types';

type Gender = 'female' | 'male';
type Job = {
  status: 'queued' | 'processing' | 'completed' | 'failed' | 'cancelled';
  voiceGender: Gender;
  totalChapters: number;
  completedChapters: number;
};
type Status = {
  job: Job | null;
  queuePosition: number | null;
  isVip: boolean;
  vipFastLaneAvailable: boolean;
  readyChapters: number;
};

function ChapterAudio({ lesson }: { lesson: LessonSummary }) {
  const ref = useRef<HTMLAudioElement>(null);
  const media = useNativeMediaSource(lessonAudioUrl(lesson.id), ref);
  return (
    <audio
      ref={ref}
      className="mt-1 w-full"
      controls
      preload="metadata"
      src={media.src}
      onLoadedMetadata={media.onLoadedMetadata}
      onError={() => void media.onError()}
      aria-label={lesson.title}
    />
  );
}

export default function AudiobookPanel({
  collectionId,
  lessons,
  onReadyChange,
}: {
  collectionId: string;
  lessons: LessonSummary[];
  onReadyChange: () => Promise<void>;
}) {
  const t = useTranslations('library.audiobook');
  const [status, setStatus] = useState<Status | null>(null);
  const [gender, setGender] = useState<Gender>('female');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'limit' | 'generic' | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const ready = useRef<number | null>(null);
  const callback = useRef(onReadyChange);
  callback.current = onReadyChange;
  const endpoint = `/api/collections/${encodeURIComponent(collectionId)}/audiobook`;
  const refresh = useCallback(async () => {
    const response = await apiFetch(endpoint);
    if (!response.ok) throw new Error('Failed to load audiobook');
    const next = (await response.json()) as Status;
    if (next.readyChapters > (ready.current ?? 0)) void callback.current().catch(() => {});
    ready.current = next.readyChapters;
    setStatus(next);
    setError((current) => (current === 'generic' ? null : current));
    return next;
  }, [endpoint]);
  useEffect(() => {
    let alive = true;
    void refresh().catch(() => {
      if (alive) setError('generic');
    });
    return () => {
      alive = false;
    };
  }, [refresh]);
  const active = status?.job?.status === 'queued' || status?.job?.status === 'processing';
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      void refresh().catch(() => setError('generic'));
    }, 4000);
    return () => clearInterval(timer);
  }, [active, refresh]);
  async function action(method: 'POST' | 'DELETE') {
    setBusy(true);
    setError(null);
    try {
      const response = await apiFetch(endpoint, {
        method,
        ...(method === 'POST'
          ? {
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ voiceGender: gender }),
            }
          : {}),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        setError(
          response.status === 409 && payload.code === 'FREE_AUDIOBOOK_LIMIT' ? 'limit' : 'generic',
        );
        return;
      }
      await refresh();
    } catch {
      setError('generic');
    } finally {
      setBusy(false);
    }
  }
  const job = status?.job;
  const total = job?.totalChapters ?? 0;
  const completed = Math.min(total, job?.completedChapters ?? 0);
  const progress = total ? Math.round((completed / total) * 100) : 0;
  const readyLessons = lessons.filter((lesson) => Boolean(lesson.hasAudio));
  return (
    <section
      className="mb-6 rounded-2xl border border-primary/20 bg-[var(--primary-soft)] p-4 sm:p-5"
      aria-labelledby="audiobook-heading"
      data-testid="audiobook-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2
          id="audiobook-heading"
          className="flex items-center gap-2 font-semibold text-balance text-foreground"
        >
          <Headphones className="size-5 text-primary" aria-hidden />
          {t('title')}
        </h2>
        <p className="text-sm text-muted-foreground">{t('description')}</p>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        <span className="rounded-full border border-primary/25 bg-card px-3 py-1.5 font-medium text-foreground">
          {t('fastComparison')}
          {status?.isVip && status.vipFastLaneAvailable ? ` · ${t('activeBadge')}` : ''}
        </span>
        <span className="rounded-full border border-border bg-background px-3 py-1.5 text-foreground">
          {t('freeComparison')}
        </span>
        {status && !status.isVip && (
          <Link
            href="/pricing"
            className="inline-flex min-h-11 items-center font-semibold text-primary underline"
          >
            {t('upgradeLink')} →
          </Link>
        )}
        {status?.isVip && !status.vipFastLaneAvailable && (
          <span className="text-sm text-foreground">{t('paidLane')}</span>
        )}
      </div>
      {status && !active && (
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <fieldset>
            <legend className="mb-1 text-sm font-medium">{t('voice')}</legend>
            <div className="flex gap-2">
              {(['female', 'male'] as const).map((value) => (
                <Button
                  key={value}
                  type="button"
                  variant={gender === value ? 'default' : 'outline'}
                  aria-pressed={gender === value}
                  onClick={() => setGender(value)}
                >
                  {t(value)}
                </Button>
              ))}
            </div>
          </fieldset>
          <Button
            type="button"
            disabled={busy || lessons.length === 0}
            onClick={() => void action('POST')}
          >
            {job?.status === 'completed' || job?.status === 'failed'
              ? t('regenerate')
              : t('generate')}
          </Button>
        </div>
      )}
      {active && job && (
        <div className="mt-4 space-y-2" aria-live="polite">
          <div className="flex flex-wrap justify-between gap-2 text-sm">
            <span>{t('progress', { completed, total })}</span>
            {job.status === 'queued' && !status?.isVip && status?.queuePosition != null && (
              <span>{t('queue', { position: status.queuePosition })}</span>
            )}
          </div>
          <progress
            className="h-2 w-full accent-primary"
            value={progress}
            max={100}
            aria-label={t('progress', { completed, total })}
          />
          {completed > 0 && <p className="text-sm text-muted-foreground">{t('listenNow')}</p>}
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => void action('DELETE')}
          >
            {t('cancel')}
          </Button>
        </div>
      )}
      {job?.status === 'failed' && (
        <p className="mt-3 text-sm text-destructive" role="alert">
          {t('failed')}
        </p>
      )}
      {error && (
        <p className="mt-3 text-sm text-destructive" role="alert">
          {error === 'limit' ? t('limit') : t('error')}{' '}
          {error === 'generic' && (
            <button
              type="button"
              className="font-semibold underline"
              onClick={() => {
                setError(null);
                void refresh().catch(() => setError('generic'));
              }}
            >
              {t('retry')}
            </button>
          )}{' '}
          {error === 'limit' && (
            <Link href="/pricing" className="font-semibold underline">
              {t('upgradeLink')}
            </Link>
          )}
        </p>
      )}
      {readyLessons.length > 0 && (
        <div className="mt-4 border-t border-primary/15 pt-3">
          <h3 className="text-sm font-semibold">{t('readyHeading')}</h3>
          <ul className="mt-2 space-y-2">
            {readyLessons.map((lesson) => (
              <li key={lesson.id} className="text-sm">
                <button
                  type="button"
                  className="min-h-11 text-left font-medium text-primary underline"
                  onClick={() => setPlaying(playing === lesson.id ? null : lesson.id)}
                >
                  {lesson.title}
                </button>
                {playing === lesson.id && <ChapterAudio lesson={lesson} />}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
