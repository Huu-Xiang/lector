'use client';

import { useEffect, useRef, useState } from 'react';
import {
  clearBookAudio,
  downloadBookAudio,
  getBookAudioStatus,
  serverTtsConfigured,
  type BookAudioStatus,
} from '@/lib/offline/tts-audio';
import { getLesson, getLessonsForCollection, getSettingCached } from '@/lib/data-layer';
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
  const [audioStatus, setAudioStatus] = useState<BookAudioStatus | null>(null);
  const [audioBusy, setAudioBusy] = useState(false);
  const [configured, setConfigured] = useState(false);
  const audioController = useRef<AbortController | null>(null);
  useEffect(() => {
    let live = true;
    void serverTtsConfigured().then((value) => {
      if (live) setConfigured(value);
    });
    const timer = setTimeout(() => setAudioStatus(getBookAudioStatus(collection.id, language)), 0);
    return () => {
      live = false;
      clearTimeout(timer);
      audioController.current?.abort();
    };
  }, [collection.id, language, userId]);
  async function activateAudio(remove = false) {
    if (audioBusy || !userId) return;
    const controller = new AbortController();
    audioController.current = controller;
    setAudioBusy(true);
    try {
      if (remove || audioStatus?.status === 'downloaded') {
        await clearBookAudio(collection.id, language);
        setAudioStatus(null);
      } else {
        const gender = await getSettingCached<string>('ttsVoiceGender');
        controller.signal.throwIfAborted();
        const options = { language, signal: controller.signal };
        const summaries = await getLessonsForCollection(collection.id, options);
        if (!summaries.length) throw new Error('Book has no chapters');
        const lessons = [];
        for (const summary of summaries) {
          const lesson = await getLesson(summary.id, options);
          controller.signal.throwIfAborted();
          if (!lesson || lesson.collectionId !== collection.id)
            throw new Error('Chapter unavailable');
          lessons.push(lesson);
        }
        await downloadBookAudio({
          bookId: collection.id,
          language,
          lessons,
          voiceGender: gender === 'male' ? 'male' : 'female',
          signal: controller.signal,
          onProgress: () => setAudioStatus(getBookAudioStatus(collection.id, language)),
        });
      }
    } catch {
      if (!controller.signal.aborted) toast.error(t('audioFailed'));
    } finally {
      if (audioController.current === controller) setAudioBusy(false);
    }
  }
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
    <div className="flex flex-wrap items-center gap-1">
      <Button
        variant="ghost"
        className="min-h-11 max-w-full gap-2 text-sm"
        disabled={
          !userId || busy || (collection.lessonCount === 0 && state.status !== 'downloaded')
        }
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
      {(configured || audioStatus) && (
        <>
          <Button
            variant="ghost"
            className="min-h-11 max-w-full gap-2 text-sm"
            data-testid="book-audio-download"
            disabled={!userId || audioBusy || (collection.lessonCount === 0 && !audioStatus)}
            onClick={() => void activateAudio()}
            aria-busy={audioBusy}
          >
            {audioBusy && <LoaderCircle className="size-4 shrink-0 animate-spin" aria-hidden />}
            <span className="whitespace-normal" role="status">
              {audioBusy
                ? t('audioDownloading', {
                    done: audioStatus?.done ?? 0,
                    total: audioStatus?.total ?? 0,
                  })
                : audioStatus?.status === 'downloaded'
                  ? t('audioRemove')
                  : t('audioDownload')}
            </span>
          </Button>
          {audioStatus?.status === 'partial' && !audioBusy && (
            <Button
              variant="ghost"
              className="min-h-11"
              onClick={() => {
                void activateAudio(true);
              }}
            >
              {t('audioRemove')}
            </Button>
          )}
          {audioBusy && (
            <Button
              variant="ghost"
              className="min-h-11"
              onClick={() => {
                audioController.current?.abort();
              }}
            >
              {t('audioCancel')}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
