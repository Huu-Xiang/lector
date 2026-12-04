'use client';

import { AppLink as Link } from '@/lib/app-navigation';
import { useAppPathname as usePathname } from '@/lib/app-navigation';
import { MessageCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useLectorMode } from '@/lib/use-env';
import { buttonVariants } from '@/components/ui/button';
import { getNavLinkClassname } from '../utils';

export default function FeedbackNavLink({
  collapsed = false,
  iconOnly = false,
}: {
  collapsed?: boolean;
  iconOnly?: boolean;
}) {
  const t = useTranslations('feedback');
  const mode = useLectorMode();
  const pathname = usePathname();
  if (mode !== 'cloud') return null;
  return (
    <Link
      href="/feedback"
      className={
        iconOnly
          ? buttonVariants({
              variant: 'ghost',
              size: 'icon-lg',
              className:
                pathname === '/feedback'
                  ? 'bg-[var(--primary-soft)] text-primary'
                  : 'text-muted-foreground',
            })
          : getNavLinkClassname({
              isActive: pathname === '/feedback',
              isMobile: false,
              collapsed,
            })
      }
      aria-current={pathname === '/feedback' ? 'page' : undefined}
      title={collapsed || iconOnly ? t('nav') : undefined}
      aria-label={collapsed || iconOnly ? t('nav') : undefined}
      data-testid="feedback-nav-link"
    >
      <MessageCircle size="20" aria-hidden />
      {!collapsed && !iconOnly && t('nav')}
    </Link>
  );
}
