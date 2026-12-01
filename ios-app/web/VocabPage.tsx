'use client';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import VocabTest from '@/components/VocabTest';
import { AppLink } from '@/lib/app-navigation';
import UiLanguageSelect from '@/i18n/UiLanguageSelect';
import Recovery from './Recovery';
import type { VocabTestData } from '@/lib/vocab-test';
import type { VocabTestBook } from '@/lib/vocab-test-data';
export default function VocabPage() {
  const search = useSearchParams();
  const locale = useLocale();
  const t = useTranslations('chrome.error');
  const language = search.get('language') ?? 'en';
  const bank = language === 'en' && locale === 'ru' ? 'en-ru' : language;
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState<{
    bank: string;
    data: Omit<VocabTestData, 'bands'> & { bands: { from: number; to: number }[] };
    books: VocabTestBook[];
  } | null>(null);
  useEffect(() => {
    let stopped = false;
    if (['en', 'en-ru', 'fr', 'es'].includes(bank))
      void fetch(`/native-data/${bank}.json`)
        .then((r) => {
          if (!r.ok) throw new Error();
          return r.json();
        })
        .then((data) => {
          if (!stopped) setLoaded({ bank, ...data });
        })
        .catch(() => {
          if (!stopped) setFailed(true);
        });
    return () => {
      stopped = true;
    };
  }, [bank]);
  if (failed) return <Recovery />;
  if (!['en', 'fr', 'es'].includes(language) || search.getAll('language').length > 1)
    return <p role="alert">{t('body')}</p>;
  return (
    <main
      data-startup-usable={loaded?.bank === bank ? '' : undefined}
      className="mx-auto w-full max-w-3xl p-6"
    >
      <UiLanguageSelect />
      <nav>
        {['en', 'fr', 'es'].map((code) => (
          <AppLink key={code} href={`/vocab-test/${code}`} className="mr-4">
            {new Intl.DisplayNames([locale], { type: 'language' }).of(code)}
          </AppLink>
        ))}
      </nav>
      {loaded?.bank === bank && (
        <VocabTest
          key={bank}
          targetLanguage={language as 'en' | 'fr' | 'es'}
          meta={{
            bands: loaded.data.bands.map(({ from, to }) => ({ from, to })),
            source: loaded.data.source,
            answerLanguage: loaded.data.answerLanguage,
          }}
          books={loaded.books}
          wordsUrl={`/native-data/${bank}-words.json`}
        />
      )}
    </main>
  );
}
