'use client';

import { useTranslations } from 'next-intl';

export default function SupportEmail() {
  const t = useTranslations('feedback');
  return (
    <p className="text-sm text-muted-foreground">
      {t('emailContact')}{' '}
      <a
        href="mailto:privacy@readfox.app"
        className="inline-flex min-h-11 items-center rounded-sm underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        privacy@readfox.app
      </a>
    </p>
  );
}
