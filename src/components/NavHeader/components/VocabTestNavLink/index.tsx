'use client';

import { AppLink as Link } from '@/lib/app-navigation';
import { useAppPathname as usePathname } from '@/lib/app-navigation';
import { Gauge } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useActiveLanguage } from '@/utils/hooks';
import { buttonVariants } from '@/components/ui/button';

export default function VocabTestNavLink() {
  const t = useTranslations('vocabTest');
  const language = useActiveLanguage().code;
  const pathname = usePathname();
  const isActive = pathname === '/vocab-test' || pathname === '/vocab-test/history';
  if (language !== 'en' && !isActive) return null;
  return (
    <Link
      href="/vocab-test"
      className={buttonVariants({ variant: 'outline', className: 'min-h-11 gap-2' })}
      aria-current={isActive ? 'page' : undefined}
      data-testid="vocab-test-nav-link"
    >
      <Gauge size="20" aria-hidden />
      {t('navLink')}
    </Link>
  );
}
