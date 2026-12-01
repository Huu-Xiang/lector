'use client';
import { useEffect, useState } from 'react';
import { AppLink } from '@/lib/app-navigation';
import { useTranslations } from 'next-intl';
import Recovery from './Recovery';
import type { Starter } from './starter-types';
export default function StarterPage() {
  const t = useTranslations('common');
  const [failed, setFailed] = useState(false);
  const [books, setBooks] = useState<Starter[]>([]);
  useEffect(() => {
    void fetch('/native-data/starters.json')
      .then((r) => {
        if (!r.ok) throw new Error();
        return r.json();
      })
      .then(setBooks)
      .catch(() => setFailed(true));
  }, []);
  if (failed) return <Recovery />;
  return (
    <main
      data-startup-usable={books.length ? '' : undefined}
      className="mx-auto max-w-prose space-y-8 p-6"
    >
      <AppLink href="/">{t('appName')}</AppLink>
      {books.map((book) => (
        <article key={book.id} lang={book.language}>
          <h1 className="text-2xl">{book.title}</h1>
          <p>{book.author}</p>
          <div className="font-serif text-lg leading-relaxed whitespace-pre-wrap">{book.text}</div>
          <a href={book.source.url} target="_blank" rel="noreferrer">
            {book.source.name} · {book.source.license}
          </a>
        </article>
      ))}
    </main>
  );
}
