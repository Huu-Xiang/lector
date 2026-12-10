import { renderToStaticMarkup } from 'react-dom/server';
import type { AnchorHTMLAttributes } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  native: false,
  collapsed: false,
  pathname: '/settings',
  language: 'en',
  stage: 'practice',
}));
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('@/lib/app-navigation', () => ({
  useAppPathname: () => state.pathname,
  AppLink: ({
    scroll: _scroll,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement> & { scroll?: boolean }) => {
    void _scroll;
    return <a {...props} />;
  },
}));
vi.mock('@/lib/native-app', () => ({ useIsNativeApp: () => state.native, haptic: vi.fn() }));
vi.mock('@/lib/use-env', () => ({ useLectorMode: () => 'cloud' }));
vi.mock('@/utils/hooks', () => ({
  useSidebarCollapsed: () => ({ collapsed: state.collapsed, setCollapsed: vi.fn() }),
  useActiveLanguage: () => ({ code: state.language }),
}));
vi.mock('@/components/NativeBridge/use-tab-preference', () => ({
  useTabPreference: () => ['none'],
}));
vi.mock('@/lib/post-onboarding-tour', () => ({
  usePostOnboardingTour: () => ({ stage: state.stage }),
  advancePostOnboardingTour: vi.fn(),
  finishPostOnboardingTour: vi.fn(),
}));
vi.mock('./useReviewReady', () => ({ useReviewReady: () => 7 }));
vi.mock('@/components/ThemeToggle', () => ({ default: () => null }));
vi.mock('@/components/LanguageSelector', () => ({ default: () => null }));
vi.mock('@/components/NewLanguagePrompt', () => ({ default: () => null }));
vi.mock('@/components/PendingInvite', () => ({ default: () => null }));
vi.mock('@/components/WhatsNew', () => ({
  default: () => <button data-testid="whats-new-button" />,
}));
vi.mock('@/components/OnboardingTip', () => ({
  default: ({ testId }: { testId: string }) => <span data-testid={testId} />,
}));
vi.mock('./components/AiQuota', () => ({ default: () => null }));
vi.mock('./components/AppName', () => ({ default: () => null }));
vi.mock('./components/AccountMenu', () => ({ default: () => null }));
vi.mock('./components/NativeTopBar', () => ({ default: () => null }));
vi.mock('./components/UpgradeLink', () => ({ default: () => <a href="/subscribe">Upgrade</a> }));
vi.mock('./components/SidebarCollapseButton', () => ({ default: () => null }));
vi.mock('./components/AdminNavLink', () => ({ default: () => <a href="/admin">Admin</a> }));

import NavHeader from './index';
import { navLinks } from './constants';
import VocabTestNavLink from './components/VocabTestNavLink';

beforeEach(() => {
  state.native = false;
  state.collapsed = false;
  state.pathname = '/settings';
  state.language = 'en';
  state.stage = 'practice';
});

it.each([false, true])(
  'keeps six core links plus Admin, with separate utilities when collapsed=%s',
  (collapsed) => {
    state.collapsed = collapsed;
    const html = renderToStaticMarkup(<NavHeader />);
    const aside = html.match(/<aside[\s\S]*?<\/aside>/)![0];
    const nav = aside.match(/<nav[\s\S]*?<\/nav>/)![0];
    expect([...nav.matchAll(/href="([^"]+)"/g)].map((match) => match[1])).toEqual([
      '/',
      '/discover',
      '/practice',
      '/journal',
      '/vocab',
      '/stats',
      '/admin',
    ]);
    expect(nav).toContain('nav-badge-desktop');
    expect(nav).toContain('post-onboarding-practice-tip-desktop');
    const utilities = aside.slice(aside.indexOf('data-testid="sidebar-utilities"'));
    expect(utilities).toContain(collapsed ? 'flex-col' : 'justify-center');
    expect(utilities).toMatch(
      /href="\/settings"[^>]*aria-label="settings"[^>]*title="settings"[^>]*aria-current="page"/,
    );
    expect(utilities).toContain('text-primary');
    expect(utilities).toContain('whats-new-button');
    expect(utilities).toMatch(/href="\/feedback"[^>]*title="nav"[^>]*aria-label="nav"/);
    expect(aside).not.toContain('/vocab-test');
    expect(html).toContain('native-bottom-nav');
  },
);

it('preserves the vocab tour tip', () => {
  state.stage = 'vocab';
  expect(renderToStaticMarkup(<NavHeader />)).toContain('post-onboarding-vocab-tip-desktop');
});

it('renders a labeled vocabulary test action for English learners', () => {
  const html = renderToStaticMarkup(<VocabTestNavLink />);
  expect(html).toContain('href="/vocab-test"');
  expect(html).toContain('navLink</a>');
  state.language = 'fr';
  expect(renderToStaticMarkup(<VocabTestNavLink />)).toBe('');
});

it('retains the Settings title in the shared native navigation metadata', () => {
  expect(navLinks.find((link) => link.href === '/settings')?.labelKey).toBe('settings');
});

it('hides web purchase links in the native sidebar while retaining web upgrades', () => {
  expect(renderToStaticMarkup(<NavHeader />)).toContain('href="/subscribe"');
  state.native = true;
  const html = renderToStaticMarkup(<NavHeader />);
  const aside = html.match(/<aside[\s\S]*?<\/aside>/)![0];
  expect(aside).not.toMatch(/href="\/(subscribe|pricing|checkout|install)/);
  expect(aside).toContain('href="/settings"');
  expect(aside).toContain('native-sidebar-chat');
});
