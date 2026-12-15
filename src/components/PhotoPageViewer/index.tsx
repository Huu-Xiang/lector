'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog';
import OfflineImage from '@/components/OfflineImage';
import { originalPhotoPages } from '@/lib/photo-ocr-client';

export function PhotoLightbox({
  pages,
  onClose,
}: {
  pages: { url: string; caption: string }[];
  onClose: () => void;
}) {
  const t = useTranslations('photoOcr');
  const [index, setIndex] = useState(0);
  const [zoom, setZoom] = useState(false);
  const current = pages[index] ?? pages[0];
  if (!current) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="flex max-h-[90dvh] max-w-5xl flex-col gap-3 p-4"
        data-testid="photo-lightbox"
      >
        <div className="flex flex-wrap items-center gap-2">
          <DialogTitle className="mr-auto">{t('originalPage')}</DialogTitle>
          {pages.length > 1 && (
            <label>
              {t('page')}{' '}
              <select
                aria-label={t('page')}
                value={index}
                onChange={(event) => {
                  setIndex(Number(event.target.value));
                  setZoom(false);
                }}
              >
                {pages.map((_, i) => (
                  <option key={i} value={i}>
                    {i + 1}
                  </option>
                ))}
              </select>
            </label>
          )}
          <Button variant="outline" onClick={() => setZoom(!zoom)} aria-pressed={zoom}>
            {t(zoom ? 'fit' : 'zoom')}
          </Button>
          <DialogClose className="min-h-11 px-3">{t('close')}</DialogClose>
        </div>
        <div className="min-h-0 overflow-auto text-center">
          <OfflineImage
            src={current.url}
            alt={current.caption}
            className={
              zoom
                ? 'mx-auto h-auto w-[1600px] max-w-none'
                : 'mx-auto h-auto max-h-[72dvh] max-w-full object-contain'
            }
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default function PhotoPageViewer({ sourceMeta }: { sourceMeta?: string | null }) {
  const t = useTranslations('photoOcr');
  const [open, setOpen] = useState(false);
  const pages = originalPhotoPages(sourceMeta);
  if (!pages.length) return null;
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => setOpen(true)}
        data-testid="original-page-button"
      >
        {t('originalPage')}
      </Button>
      {open && (
        <PhotoLightbox
          pages={pages.map((p) => ({ url: p.url, caption: t('pageNumber', { page: p.page }) }))}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

export function PhotoFigure({ src, alt }: { src: string; alt: string }) {
  const [open, setOpen] = useState(false);
  const t = useTranslations('photoOcr');
  return (
    <>
      <button
        type="button"
        className="max-w-full cursor-zoom-in"
        aria-label={t('zoomFigure')}
        onClick={() => setOpen(true)}
      >
        <OfflineImage
          src={src}
          alt={alt}
          className="my-3 h-auto max-h-[32rem] max-w-full rounded-xl border border-border object-contain"
        />
      </button>
      {open && (
        <PhotoLightbox pages={[{ url: src, caption: alt }]} onClose={() => setOpen(false)} />
      )}
    </>
  );
}
