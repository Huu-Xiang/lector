'use client';

import clsx from 'clsx';
import { haptic, useIsNativeApp } from '@/lib/native-app';
import { useTabPreference } from '@/components/NativeBridge/use-tab-preference';
import { hasOwnHeader, nativeTabs, selectedNativeTab } from '@/components/NativeBridge/tab-bar';
import { useAppPathname as usePathname } from '@/lib/app-navigation';
import { useTranslations } from 'next-intl';
import ThemeToggle from '@/components/ThemeToggle';
import LanguageSelector from '@/components/LanguageSelector';
import NewLanguagePrompt from '@/components/NewLanguagePrompt';
import AiQuota from './components/AiQuota';
import { isBareRoute, isSessionChromeRoute } from '@/lib/api-base';
import { useSidebarCollapsed } from '@/utils/hooks';
import {
  advancePostOnboardingTour,
  finishPostOnboardingTour,
  usePostOnboardingTour,
} from '@/lib/post-onboarding-tour';
import { learningNavLinks } from './constants';
import { useReviewReady } from './useReviewReady';
import NavLink from './components/NavLink';
import AppName from './components/AppName';
import AccountMenu from './components/AccountMenu';
import NativeTopBar from './components/NativeTopBar';
import AdminNavLink from './components/AdminNavLink';
import UpgradeLink from './components/UpgradeLink';
import FeedbackNavLink from './components/FeedbackNavLink';
import { AppLink } from '@/lib/app-navigation';
import { MessageCircle, Settings } from 'lucide-react';
import { CHAT_TOGGLE_EVENT } from '@/components/ChatWidget/constants';
import { buttonVariants } from '@/components/ui/button';
import SidebarCollapseButton from './components/SidebarCollapseButton';
import PendingInvite from '@/components/PendingInvite';
import WhatsNew from '@/components/WhatsNew';
import type { NavTourTip } from './components/NavLink';

export default function NavHeader() {
  const pathname = usePathname();
  const inApp = useIsNativeApp();
  const [extra] = useTabPreference();
  const bottomLinks = nativeTabs(inApp ? extra : 'none');
  const selected = selectedNativeTab(pathname, inApp ? extra : 'none');
  const tNav = useTranslations('nav');
  const tChat = useTranslations('chat');
  const tTour = useTranslations('chrome.tour');
  const postOnboardingTour = usePostOnboardingTour();
  const { collapsed, setCollapsed } = useSidebarCollapsed();
  const reviewReady = useReviewReady();

  const badgeFor = (href: string) =>
    href === '/practice' && reviewReady > 0
      ? { count: reviewReady, description: tNav('reviewReady', { count: reviewReady }) }
      : undefined;

  const tourTipFor = (href: string): NavTourTip | undefined => {
    if (postOnboardingTour?.stage === 'practice' && href === '/practice') {
      return {
        title: tTour('practiceTitle'),
        body: tTour('practiceBody'),
        testId: 'post-onboarding-practice-tip',
        onNavigate: () => advancePostOnboardingTour('vocab'),
        onDismiss: finishPostOnboardingTour,
      };
    }
    if (postOnboardingTour?.stage === 'vocab' && href === '/vocab') {
      return {
        title: tTour('vocabTitle'),
        body: tTour('vocabBody'),
        testId: 'post-onboarding-vocab-tip',
        onNavigate: () => advancePostOnboardingTour('anki'),
        onDismiss: finishPostOnboardingTour,
      };
    }
    return undefined;
  };

  // Auth pages are pre-session chrome (#218): no nav — its links would all
  // 401 for a signed-out cloud visitor. Same on /subscribe (#224), where
  // they'd all 402 for a locked account.
  if (!isSessionChromeRoute(pathname)) return null;

  return (
    <>
      <PendingInvite />
      <NewLanguagePrompt />
      {/* Mobile top bar — language selector, visible only on mobile */}
      <NativeTopBar />
      {!hasOwnHeader(pathname) && (
        <div className="web-topbar flex h-[var(--mobile-topbar-h)] shrink-0 items-center justify-between border-b border-border bg-card/80 px-3 py-2 backdrop-blur-sm sm:hidden print:hidden">
          <AppName />
          <div className="flex items-center gap-1">
            <UpgradeLink />
            <LanguageSelector compact />
            <WhatsNew variant="topbar" />
            <AccountMenu compact />
          </div>
        </div>
      )}

      {/* Desktop left sidebar — hidden on mobile */}
      <aside
        className={clsx(
          'app-sidebar sticky top-0 z-50 hidden h-dvh shrink-0 border-r border-border bg-card sm:flex sm:flex-col print:hidden',
          collapsed ? 'w-16' : 'w-56',
        )}
      >
        <div
          className={clsx(
            'flex h-16 shrink-0 items-center',
            collapsed ? 'flex-col justify-center gap-1 px-0' : 'justify-between gap-2 px-5',
          )}
        >
          <AppName hideName={collapsed} />
          {!inApp && <UpgradeLink iconOnly={collapsed} />}
        </div>

        <div className="shrink-0 border-b border-border pb-2">
          <LanguageSelector collapsed={collapsed} />
        </div>

        <nav
          className={clsx(
            'min-h-0 flex-1 space-y-1 py-2',
            !postOnboardingTour && 'overflow-y-auto',
            collapsed ? 'px-1' : 'px-3',
          )}
        >
          {learningNavLinks.map((link) => {
            return (
              <NavLink
                key={link.href}
                link={{ href: link.href, label: tNav(link.labelKey) }}
                isMobile={false}
                collapsed={collapsed}
                tourTip={tourTipFor(link.href)}
                badge={badgeFor(link.href)}
              />
            );
          })}
          <AdminNavLink isMobile={false} collapsed={collapsed} />
        </nav>

        <div className="shrink-0">
          <AiQuota compact={collapsed} />
        </div>

        <div
          data-testid="sidebar-utilities"
          className={clsx(
            'flex shrink-0 items-center gap-1 py-2',
            collapsed ? 'flex-col px-1' : 'justify-center px-3',
          )}
        >
          <AppLink
            href="/settings"
            aria-label={tNav('settings')}
            title={tNav('settings')}
            aria-current={pathname === '/settings' ? 'page' : undefined}
            className={buttonVariants({
              variant: 'ghost',
              size: 'icon-lg',
              className:
                pathname === '/settings'
                  ? 'bg-[var(--primary-soft)] text-primary'
                  : 'text-muted-foreground',
            })}
          >
            <Settings className="size-5" aria-hidden />
          </AppLink>
          {inApp && (
            <button
              type="button"
              aria-label={tChat('open')}
              title={tChat('open')}
              data-testid="native-sidebar-chat"
              onClick={() => {
                void haptic();
                window.dispatchEvent(new Event(CHAT_TOGGLE_EVENT));
              }}
              className={buttonVariants({ variant: 'ghost', size: 'icon-lg' })}
            >
              <MessageCircle className="size-5" aria-hidden />
            </button>
          )}
          <WhatsNew variant="sidebar" collapsed />
          <FeedbackNavLink iconOnly />
        </div>

        <div className={clsx('shrink-0', collapsed ? 'flex justify-center py-1' : '')}>
          <AccountMenu compact={collapsed} />
        </div>

        <div
          className={clsx(
            'shrink-0 border-t border-border',
            collapsed
              ? 'flex flex-col items-center gap-2 px-1 py-3'
              : 'flex items-center justify-between gap-2 px-4 py-3',
          )}
        >
          <ThemeToggle vertical={collapsed} />
          <SidebarCollapseButton collapsed={collapsed} onToggle={() => setCollapsed(!collapsed)} />
        </div>
      </aside>

      {/* Mobile bottom nav — hidden on sm+ and own-header routes like /read */}
      {!(hasOwnHeader(pathname) || isBareRoute(pathname)) && (
        <nav className="native-bottom-nav fixed right-0 bottom-0 left-0 z-50 border-t border-border bg-card sm:hidden print:hidden">
          <div className="flex items-stretch">
            {bottomLinks.map((link) => {
              return (
                <NavLink
                  key={link.href}
                  link={{ href: link.href, label: tNav(link.labelKey) }}
                  isMobile
                  active={selected === link.href}
                  tourTip={tourTipFor(link.href)}
                  badge={badgeFor(link.href)}
                />
              );
            })}
          </div>
        </nav>
      )}
    </>
  );
}
