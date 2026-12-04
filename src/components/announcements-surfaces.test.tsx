import React, { type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ native: false }));
vi.mock('@/lib/native-app', () => ({ useIsNativeApp: () => platform.native }));
vi.mock('@/lib/use-env', () => ({ useLectorMode: () => 'cloud' }));
vi.mock('@/lib/account-session', () => ({
  useAccountSession: () => ({ data: { user: { createdAt: '2026-10-01', name: 'Reader' } } }),
}));
vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({ dateTime: () => 'December 3' }),
}));
vi.mock('@/lib/app-navigation', () => ({
  AppLink: ({ children, href }: { children: ReactNode; href: string }) => (
    <a data-internal="true" href={href}>
      {children}
    </a>
  ),
}));
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ children }: { children: ReactNode }) => <>{children}</>,
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  DialogClose: ({ children }: { children: ReactNode }) => <button>{children}</button>,
}));

import AnnouncementBanner from './AnnouncementBanner';
import WhatsNew from './WhatsNew';

beforeEach(() => {
  platform.native = false;
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-03T12:00:00Z'));
});
afterEach(() => vi.restoreAllMocks());

it.each([false, true])('filters both announcement surfaces when isNativeApp = %s', (native) => {
  platform.native = native;
  for (const component of [
    <AnnouncementBanner key="banner" />,
    <WhatsNew key="panel" variant="topbar" />,
  ]) {
    const html = renderToStaticMarkup(component);
    expect(html.includes('items.iphoneTestFlight')).toBe(!native);
    expect(html.includes('https://testflight.apple.com/join/RuBepEsA')).toBe(!native);
    if (!native) {
      expect(html).toMatch(
        /href="https:\/\/testflight.apple.com\/join\/RuBepEsA"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/,
      );
      expect(html).not.toContain('data-internal="true" href="https:');
    }
  }
});

it('keeps internal announcement links in app navigation', () => {
  platform.native = true;
  for (const component of [
    <AnnouncementBanner key="banner" />,
    <WhatsNew key="panel" variant="topbar" />,
  ]) {
    expect(renderToStaticMarkup(component)).toContain('data-internal="true" href="/vocab-test"');
  }
});

it('keeps the sidebar utility icon labeled and shows the unread dot', () => {
  const html = renderToStaticMarkup(<WhatsNew variant="sidebar" collapsed />);
  expect(html).toMatch(/aria-label="buttonUnseen" title="button"/);
  expect(html).toContain('whats-new-dot');
  expect(html).toContain('size-11 justify-center');
  expect(html).not.toContain('<span>button</span>');
});
