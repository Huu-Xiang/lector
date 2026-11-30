'use client';

import { useCallback, useState } from 'react';
import { useTabScroll } from '@/lib/tab-scroll';
import { useTranslations } from 'next-intl';
import { FreeBooksContent } from '@/components/FreeBooksModal';
import PendingBookOpener from '@/components/PendingBookOpener';
import { useActiveLanguage } from '@/utils/hooks';

export default function DiscoverPage() {
  const language = useActiveLanguage().code;
  return <DiscoverContent key={language} />;
}

function DiscoverContent() {
  const t = useTranslations('library.discover');
  const [feedReady, setFeedReady] = useState(false);
  const [booksReady, setBooksReady] = useState(false);
  const markFeedReady = useCallback(() => setFeedReady(true), []);
  const markBooksReady = useCallback(() => setBooksReady(true), []);
  useTabScroll(feedReady && booksReady);

  return (
    <main className="discover-page mx-auto w-full max-w-4xl px-4 pt-4 sm:px-6 sm:pt-8">
      <PendingBookOpener />
      <h1 className="mb-6 text-xl font-semibold">{t('title')}</h1>
      <section aria-labelledby="discover-feed-heading" className="mb-8">
        <h2 id="discover-feed-heading" className="mb-3 text-base font-semibold">
          {t('daily')}
        </h2>
        <FreeBooksContent presentation="feed" onReady={markFeedReady} />
      </section>
      <section aria-labelledby="discover-books-heading">
        <h2 id="discover-books-heading" className="mb-3 text-base font-semibold">
          {t('books')}
        </h2>
        <FreeBooksContent presentation="books" onReady={markBooksReady} />
      </section>
    </main>
  );
}
