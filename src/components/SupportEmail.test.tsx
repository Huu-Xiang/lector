import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { expect, it, vi } from 'vitest';

vi.mock('@/components/PageHeader', () => ({ default: () => null }));
vi.mock('@/app/(app)/feedback/components/FeedbackForm', () => ({ default: () => null }));
vi.mock('@/app/(app)/feedback/components/WeChatContact', () => ({ default: () => null }));
vi.mock('@/components/NavHeader/components/AccountMenu', () => ({ default: () => null }));
vi.mock('@/lib/native-app', () => ({ useIsNativeApp: () => true }));
vi.mock('@/lib/account-session', () => ({ useAccountSession: () => ({ data: null }) }));
vi.mock('@/lib/app-navigation', () => ({ AppLink: () => null }));

import FeedbackPage from '@/app/(app)/feedback/page';
import MePage from '@/app/(app)/me/page';

it.each(['en', 'zh-CN', 'zh-TW', 'ja', 'ko', 'ru', 'fr'])(
  'shows a neutral email contact on Feedback and Me in %s',
  (locale) => {
    const messages = JSON.parse(readFileSync(`messages/${locale}.json`, 'utf8'));
    for (const Page of [FeedbackPage, MePage]) {
      const html = renderToStaticMarkup(
        <NextIntlClientProvider locale={locale} messages={messages}>
          <Page />
        </NextIntlClientProvider>,
      );
      expect(html).toContain('href="mailto:privacy@readfox.app"');
      expect(html).toContain(messages.feedback.emailContact);
      expect(html).not.toMatch(/TestFlight|beta|under development/i);
    }
  },
);
