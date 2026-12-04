import { renderToStaticMarkup } from 'react-dom/server';
import type { AnchorHTMLAttributes } from 'react';
import { expect, it, vi } from 'vitest';

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('@/lib/native-app', () => ({ isNativeApp: () => false, useIsNativeApp: () => false }));
vi.mock('@/lib/app-navigation', () => ({
  useAppRouter: () => ({ push: vi.fn() }),
  useAppPathname: () => '/vocab',
  AppLink: (props: AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props} />,
}));
vi.mock('@/utils/hooks', () => ({
  useActiveLanguage: () => ({ code: 'en', name: 'English', native: 'English' }),
}));
vi.mock('@/lib/data-layer', () => ({
  peekAllVocab: () => [],
  peekAllCollections: () => [],
  QUERY_SCOPES: { vocab: 'vocab', collections: 'collections' },
}));
vi.mock('@/lib/use-query-refresh', () => ({ useQueryRefresh: vi.fn() }));
vi.mock('@/lib/tab-scroll', () => ({ useTabScroll: vi.fn() }));
vi.mock('@/lib/anki-transport', () => ({ useAnkiTransport: () => 'addon' }));
vi.mock('@/lib/anki', () => ({}));
vi.mock('@/lib/anki-queue', () => ({}));
vi.mock('@/components/VocabList', () => ({ default: () => null }));
vi.mock('./components/VocabStats', () => ({ default: () => null }));
vi.mock('./components/VocabDetailModal', () => ({ default: () => null }));
vi.mock('@/lib/post-onboarding-tour', () => ({
  usePostOnboardingTour: () => null,
  finishPostOnboardingTour: vi.fn(),
}));

import VocabPage from './page';

it('places the vocabulary test link beside the vocabulary header actions', () => {
  const html = renderToStaticMarkup(<VocabPage />);
  expect(html).toMatch(/page-header[\s\S]*?<h1[^>]*>title<\/h1>[\s\S]*?href="\/vocab-test"/);
  expect(html).toContain('navLink</a>');
  expect(html).toContain('anki-addon-pill');
});
