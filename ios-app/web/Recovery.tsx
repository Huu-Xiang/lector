'use client';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
export default function Recovery() {
  const t = useTranslations('nativeBundle');
  return (
    <main
      data-startup-usable=""
      role="alert"
      className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-4 p-6"
    >
      <h1>{t('recoveryTitle')}</h1>
      <p>{t('recoveryBody')}</p>
      <Button onClick={() => window.location.reload()}>{t('retry')}</Button>
    </main>
  );
}
