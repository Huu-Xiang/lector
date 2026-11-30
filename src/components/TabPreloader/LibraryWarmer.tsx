'use client';

import { useEffect } from 'react';
import { useActiveLanguage } from '@/utils/hooks';
import { getAllCollections, getLibraryCatalog } from '@/lib/data-layer';
import { scheduleIdle } from '@/lib/offline/idle';
import { warmLanguageCovers } from '@/lib/offline/covers';
import { warmContinueReading } from '@/lib/reading-prefetch';

export default function LibraryWarmer() {
  const language = useActiveLanguage().code;
  useEffect(() => {
    const controller = new AbortController();
    const stop = scheduleIdle(() => {
      void warmContinueReading(controller.signal).catch(() => {});
      void Promise.allSettled([getLibraryCatalog(language), getAllCollections()]).then(
        (results) => {
          if (controller.signal.aborted) return;
          const books = results[0].status === 'fulfilled' ? results[0].value : [];
          const collections = results[1].status === 'fulfilled' ? results[1].value : [];
          void warmLanguageCovers(
            language,
            [
              ...books.map((book) => book.cover?.url),
              ...collections
                .filter((book) => !book.language || book.language === language)
                .map((book) => book.coverUrl),
            ].filter((url): url is string => Boolean(url)),
            controller.signal,
          );
        },
      );
    });
    return () => {
      stop();
      controller.abort();
    };
  }, [language]);
  return null;
}
