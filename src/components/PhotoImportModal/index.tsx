'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog';
import OfflineImage from '@/components/OfflineImage';
import { PhotoLightbox } from '@/components/PhotoPageViewer';
import { createStandaloneLesson, getActiveLanguage } from '@/lib/data-layer';
import {
  compressPageImage,
  cropFigureFromImage,
  loadPageImage,
  photoRequest,
  replaceFigurePlaceholders,
  type PhotoOcrResult,
} from '@/lib/photo-ocr-client';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  groupId?: string | null;
  onImported: (result: { collectionId: string; lessonId: string }) => void;
}
interface Preview {
  url: string;
  caption: string;
}

export default function PhotoImportModal({ isOpen, onClose, groupId, onImported }: Props) {
  const t = useTranslations('photoOcr');
  const [access, setAccess] = useState<boolean | null>(null);
  const [mode, setMode] = useState<'faithful' | 'paper'>('faithful');
  const [title, setTitle] = useState('');
  const [markdown, setMarkdown] = useState('');
  const [pages, setPages] = useState<Preview[]>([]);
  const [figures, setFigures] = useState<Preview[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const [phase, setPhase] = useState<'input' | 'processing' | 'review' | 'saving'>('input');
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const controller = useRef<AbortController | null>(null);
  const busy = useRef(false);
  const camera = useRef<HTMLInputElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const language = useRef(getActiveLanguage());

  useEffect(() => {
    const abort = new AbortController();
    void photoRequest<{ allowed: boolean }>('photo-ocr', undefined, abort.signal)
      .then((value) => setAccess(value.allowed))
      .catch(() => {
        if (!abort.signal.aborted) setError('OCR_FAILED');
      });
    return () => {
      abort.abort();
      controller.current?.abort();
    };
  }, []);

  const uploadAsset = (dataUrl: string, signal: AbortSignal) =>
    photoRequest<{ url: string }>('photo-assets', { dataUrl }, signal);
  async function process(files: File[]) {
    if (busy.current) return;
    if (files.length < 1 || files.length > 10) {
      setError('TOO_MANY_PAGES');
      return;
    }
    busy.current = true;
    const abort = new AbortController();
    controller.current = abort;
    setPhase('processing');
    setError('');
    const originals: Preview[] = [];
    const crops: Preview[] = [];
    const texts: string[] = [];
    let detectedTitle = '';
    try {
      for (let index = 0; index < files.length; index++) {
        setProgress(t('recognizing', { page: index + 1, total: files.length }));
        const dataUrl = await compressPageImage(files[index]);
        if (abort.signal.aborted) return;
        const result = await photoRequest<PhotoOcrResult>(
          'photo-ocr',
          { imageDataUrl: dataUrl, language: language.current, mode },
          abort.signal,
        );
        const original = await uploadAsset(dataUrl, abort.signal);
        originals.push({ url: original.url, caption: t('pageNumber', { page: index + 1 }) });
        detectedTitle ||= result.title;
        setProgress(t('cropping', { page: index + 1, total: files.length }));
        const image = await loadPageImage(dataUrl);
        const map: Record<string, Preview> = Object.create(null);
        for (const figure of result.figures) {
          const crop = cropFigureFromImage(image, figure.box_2d);
          const asset = await uploadAsset(crop, abort.signal);
          map[figure.id] = { url: asset.url, caption: figure.caption };
          crops.push(map[figure.id]);
        }
        texts.push(replaceFigurePlaceholders(result.markdown, map));
      }
      if (abort.signal.aborted) return;
      setTitle(detectedTitle || files[0].name.replace(/\.[^.]+$/, ''));
      setMarkdown(texts.join('\n\n---\n\n'));
      setPages(originals);
      setFigures(crops);
      setPhase('review');
    } catch (cause) {
      if (abort.signal.aborted) return;
      setError(cause instanceof Error ? cause.message : 'OCR_FAILED');
      setPhase('input');
    } finally {
      busy.current = false;
    }
  }

  async function save() {
    if (busy.current || !title.trim() || !markdown.trim()) return;
    if (getActiveLanguage() !== language.current) {
      setError('LANGUAGE_CHANGED');
      return;
    }
    busy.current = true;
    setPhase('saving');
    setError('');
    try {
      const result = await createStandaloneLesson({
        title: title.trim(),
        author: '',
        textContent: markdown,
        groupId,
        sourceMeta: JSON.stringify({
          kind: 'photo-ocr',
          originalPages: pages.map((p, index) => ({ page: index + 1, url: p.url })),
        }),
      });
      onImported(result);
    } catch {
      setError('SAVE_FAILED');
      setPhase('review');
    } finally {
      busy.current = false;
    }
  }

  const errorKey = [
    'UPGRADE_REQUIRED',
    'OCR_DAILY_LIMIT',
    'PHOTO_STORAGE_LIMIT',
    'INVALID_IMAGE',
    'TOO_MANY_PAGES',
    'SAVE_FAILED',
    'LANGUAGE_CHANGED',
  ].includes(error)
    ? error
    : 'OCR_FAILED';
  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && phase !== 'saving') {
          controller.current?.abort();
          onClose();
        }
      }}
    >
      <DialogContent
        className="max-h-[90dvh] max-w-3xl overflow-y-auto p-5"
        data-testid="photo-import-modal"
      >
        <div className="mb-4 flex items-center justify-between gap-3">
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogClose disabled={phase === 'saving'} className="min-h-11 px-3">
            {t('close')}
          </DialogClose>
        </div>
        {error && (
          <p role="alert" className="mb-3 text-destructive">
            {t(`errors.${errorKey}`)}
          </p>
        )}
        {access === null ? (
          <p role="status">{t('loading')}</p>
        ) : !access ? (
          <div className="space-y-4 rounded-xl border p-5">
            <h3 className="font-semibold">{t('proTitle')}</h3>
            <p>{t('proDescription')}</p>
            <Link href="/pricing" className="text-primary underline">
              {t('pricing')}
            </Link>
          </div>
        ) : (
          <>
            {phase === 'input' && (
              <div className="space-y-4">
                <label className="block">
                  {t('mode')}
                  <select
                    className="mt-2 block w-full rounded-lg border bg-background p-3"
                    value={mode}
                    onChange={(e) => setMode(e.target.value as typeof mode)}
                  >
                    <option value="faithful">{t('faithful')}</option>
                    <option value="paper">{t('paper')}</option>
                  </select>
                </label>
                <div className="flex flex-wrap gap-3">
                  <Button onClick={() => camera.current?.click()}>{t('takePhoto')}</Button>
                  <Button variant="outline" onClick={() => upload.current?.click()}>
                    {t('uploadPhotos')}
                  </Button>
                </div>
                <input
                  ref={camera}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="hidden"
                  data-testid="photo-camera"
                  onChange={(e) => {
                    void process(Array.from(e.target.files || []));
                    e.target.value = '';
                  }}
                />
                <input
                  ref={upload}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  data-testid="photo-upload"
                  onChange={(e) => {
                    void process(Array.from(e.target.files || []));
                    e.target.value = '';
                  }}
                />
                <p className="text-sm text-muted-foreground">{t('batchHint')}</p>
                <p className="text-xs text-muted-foreground">{t('copyright')}</p>
              </div>
            )}
            {phase === 'processing' && (
              <p role="status" aria-live="polite">
                {progress}
              </p>
            )}
            {(phase === 'review' || phase === 'saving') && (
              <div className="space-y-4">
                <h3 className="font-semibold">{t('review')}</h3>
                <label className="block">
                  {t('lessonTitle')}
                  <input
                    data-testid="photo-title"
                    className="mt-1 block w-full rounded-lg border bg-background p-3"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </label>
                <label className="block">
                  {t('markdown')}
                  <textarea
                    ref={editor}
                    data-testid="photo-markdown"
                    className="mt-1 block min-h-64 w-full rounded-lg border bg-background p-3 font-mono text-sm"
                    value={markdown}
                    onChange={(e) => setMarkdown(e.target.value)}
                  />
                </label>
                {markdown.includes('[?]') && (
                  <p className="text-sm">
                    <mark className="rounded bg-amber-200 px-1 text-black">[?]</mark>{' '}
                    {t('uncertain', { count: markdown.split('[?]').length - 1 })}
                  </p>
                )}
                {markdown.includes('[?]') && (
                  <div className="flex flex-wrap gap-2">
                    {Array.from(markdown.matchAll(/\[\?\]/g))
                      .slice(0, 50)
                      .map((match) => (
                        <button
                          type="button"
                          key={match.index}
                          className="rounded border px-2 py-1 text-sm"
                          onClick={() => {
                            editor.current?.focus();
                            editor.current?.setSelectionRange(match.index, match.index + 3);
                          }}
                        >
                          {markdown.slice(Math.max(0, match.index - 20), match.index)}
                          <mark className="bg-amber-200 text-black">[?]</mark>
                          {markdown.slice(match.index + 3, match.index + 23)}
                        </button>
                      ))}
                  </div>
                )}
                <p className="text-sm text-muted-foreground">{t('originals')}</p>
                <div className="flex gap-3 overflow-x-auto">
                  {pages.map((p) => (
                    <button
                      key={p.url}
                      type="button"
                      aria-label={p.caption || t('zoomFigure')}
                      onClick={() => setPreview(p)}
                    >
                      <OfflineImage
                        src={p.url}
                        alt={p.caption}
                        className="h-28 w-20 shrink-0 rounded border object-contain"
                      />
                    </button>
                  ))}
                </div>
                {figures.length > 0 && (
                  <>
                    <p className="text-sm text-muted-foreground">{t('figures')}</p>
                    <div className="flex gap-3 overflow-x-auto">
                      {figures.map((p) => (
                        <button
                          key={p.url}
                          type="button"
                          aria-label={p.caption || t('zoomFigure')}
                          onClick={() => setPreview(p)}
                        >
                          <OfflineImage
                            src={p.url}
                            alt={p.caption}
                            className="h-24 max-w-40 rounded border object-contain"
                          />
                        </button>
                      ))}
                    </div>
                  </>
                )}
                <Button
                  disabled={phase === 'saving' || !title.trim() || !markdown.trim()}
                  onClick={() => void save()}
                  data-testid="photo-save"
                >
                  {t(phase === 'saving' ? 'saving' : 'addToLibrary')}
                </Button>
              </div>
            )}
          </>
        )}
        {preview && <PhotoLightbox pages={[preview]} onClose={() => setPreview(null)} />}
      </DialogContent>
    </Dialog>
  );
}
