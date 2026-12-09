'use client';

import { Headphones } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AppLink as Link } from '@/lib/app-navigation';
import { getEntitlements } from '@/lib/data-layer';

export default function ProAudiobookPerkStrip() {
  const t = useTranslations('library.audiobook');
  const [paid, setPaid] = useState<boolean | null>(null);
  useEffect(() => {
    let active = true;
    void getEntitlements()
      .then((ent) => {
        if (active && ent) setPaid(ent.plan !== 'free');
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-primary/20 bg-[var(--primary-soft)] p-3 text-sm text-foreground"
      data-testid="pro-audiobook-perk"
    >
      <Headphones className="size-5 shrink-0 text-primary" aria-hidden="true" />
      <p className="min-w-0 flex-1 basis-48">{t('perkCopy')}</p>
      {paid === false && (
        <Link
          href="/pricing"
          className="inline-flex min-h-11 items-center font-semibold text-primary underline"
        >
          {t('perkLink')} →
        </Link>
      )}
      {paid === true && (
        <span className="rounded-full border border-primary/25 bg-card px-3 py-1 text-xs font-semibold text-primary">
          {t('perkIncluded')}
        </span>
      )}
    </div>
  );
}
