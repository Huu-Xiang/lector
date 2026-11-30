'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Download, LoaderCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import type { Collection } from '@/types';
import { activeTenantId } from '@/lib/language-cache';
import { getActiveLanguage } from '@/lib/data-layer';
import { downloadBook, getDownloadedBook, removeDownloadedBook } from '@/lib/offline/books';

type State = {
  status: 'idle' | 'checking' | 'downloading' | 'downloaded' | 'removing';
  done: number;
  total: number;
};

export default function BookDownloadControl({ collection }: { collection: Collection }) {
  const t = useTranslations('library.collection.offline');
  const userId = activeTenantId();
  const language = collection.language ?? getActiveLanguage();
  const [state, setState] = useState<State>({ status: 'checking', done: 0, total: 0 });
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    controller.current = abort;
    if (userId) {
      void getDownloadedBook(userId, language, collection.id)
        .then((book) => {
          if (!abort.signal.aborted)
            setState({ status: book ? 'downloaded' : 'idle', done: 0, total: 0 });
        })
        .catch(() => {
          if (!abort.signal.aborted) setState({ status: 'idle', done: 0, total: 0 });
        });
    }
    return () => abort.abort();
  }, [userId, language, collection.id]);

  const busy =
    state.status === 'downloading' || state.status === 'removing' || state.status === 'checking';
  async function activate() {
    const signal = controller.current?.signal;
    if (!userId || !signal || signal.aborted || busy) return;
    const removing = state.status === 'downloaded';
    setState({
      status: removing ? 'removing' : 'downloading',
      done: 0,
      total: collection.lessonCount,
    });
    try {
      if (removing) await removeDownloadedBook(userId, language, collection.id);
      else
        await downloadBook(
          { ...collection, language },
          {
            signal,
            onProgress: (done, total) => {
              if (!signal.aborted) setState({ status: 'downloading', done, total });
            },
          },
        );
      if (!signal.aborted)
        setState({ status: removing ? 'idle' : 'downloaded', done: 0, total: 0 });
    } catch {
      if (!signal.aborted) {
        setState({ status: removing ? 'downloaded' : 'idle', done: 0, total: 0 });
        toast.error(t('failed'));
      }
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
        {state.status === 'downloading'
          ? t('downloading', { done: state.done, total: state.total })
          : state.status === 'downloaded' || state.status === 'removing'
            ? t('downloaded')
            : t('download')}
      </span>
    </Button>
  );
}
