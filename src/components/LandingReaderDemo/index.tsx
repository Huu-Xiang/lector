'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Sparkles } from 'lucide-react';
import { useTranslations } from 'next-intl';

interface DemoWord {
  text: string;
  gloss?: string;
  pos?: string;
  note?: string;
}

interface DemoSample {
  id: 'fr' | 'es' | 'en';
  label: string;
  bookTitle: string;
  tokens: DemoWord[];
  defaultIndex: number;
}

export const SAMPLES: readonly DemoSample[] = [
  {
    id: 'fr',
    label: 'Français',
    bookTitle: 'Le Petit Prince',
    defaultIndex: 4,
    tokens: [
      { text: 'On ' },
      { text: 'ne ' },
      { text: 'voit', gloss: 'sees', pos: 'verb', note: 'present tense of voir (to see)' },
      { text: ' ' },
      { text: 'bien', gloss: 'clearly / well', pos: 'adverb', note: 'here: truly, clearly' },
      { text: " qu'" },
      { text: 'avec', gloss: 'with', pos: 'preposition' },
      { text: ' le ' },
      { text: 'cœur', gloss: 'heart', pos: 'noun (m.)', note: 'figurative seat of feeling' },
      { text: '. ' },
      { text: "L'" },
      {
        text: 'essentiel',
        gloss: 'what is essential',
        pos: 'noun (m.)',
        note: 'the most important thing',
      },
      { text: ' est ' },
      { text: 'invisible', gloss: 'invisible', pos: 'adjective' },
      { text: ' pour les ' },
      { text: 'yeux', gloss: 'eyes', pos: 'noun (m. pl.)', note: 'irregular plural of œil' },
      { text: '.' },
    ],
  },
  {
    id: 'es',
    label: 'Español',
    bookTitle: 'Don Quijote',
    defaultIndex: 5,
    tokens: [
      { text: 'En un ' },
      { text: 'lugar', gloss: 'place / village', pos: 'noun (m.)' },
      { text: ' de la Mancha, de cuyo ' },
      { text: 'nombre', gloss: 'name', pos: 'noun (m.)' },
      { text: ' no quiero ' },
      {
        text: 'acordarme',
        gloss: 'to remember',
        pos: 'verb (refl.)',
        note: 'acordarse + me ("remind myself / recall")',
      },
      { text: ', no ha mucho ' },
      { text: 'tiempo', gloss: 'time', pos: 'noun (m.)' },
      { text: ' que ' },
      { text: 'vivía', gloss: 'lived', pos: 'verb', note: 'imperfect of vivir (to live)' },
      { text: ' un ' },
      {
        text: 'hidalgo',
        gloss: 'minor nobleman',
        pos: 'noun (m.)',
        note: 'historical Spanish gentry',
      },
      { text: '.' },
    ],
  },
  {
    id: 'en',
    label: 'English',
    bookTitle: 'Alice in Wonderland',
    defaultIndex: 5,
    tokens: [
      { text: 'Alice was beginning to get very ' },
      { text: 'tired', gloss: 'weary, bored', pos: 'adjective' },
      { text: ' of sitting by her sister on the ' },
      { text: 'bank', gloss: 'riverbank', pos: 'noun', note: 'sloping ground beside a river' },
      { text: ', and once or twice she had ' },
      {
        text: 'peeped',
        gloss: 'glanced quickly',
        pos: 'verb',
        note: 'past tense of peep (look furtively)',
      },
      { text: ' into the book her sister was reading.' },
    ],
  },
];

export default function LandingReaderDemo() {
  const t = useTranslations('landing.quickDemo');
  const [sampleId, setSampleId] = useState<DemoSample['id']>('fr');
  const sample = SAMPLES.find((s) => s.id === sampleId) ?? SAMPLES[0];
  const [selectedIndex, setSelectedIndex] = useState<number>(sample.defaultIndex);

  const activeWord = sample.tokens[selectedIndex]?.gloss
    ? sample.tokens[selectedIndex]
    : sample.tokens.find((w) => w.gloss);

  function switchSample(next: DemoSample) {
    setSampleId(next.id);
    setSelectedIndex(next.defaultIndex);
  }

  return (
    <div
      data-testid="landing-reader-demo"
      className="w-full overflow-hidden rounded-2xl border border-border/80 bg-card shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 px-5 py-3.5 sm:px-6">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            {t('badge')}
          </span>
          <span className="text-border" aria-hidden="true">
            ·
          </span>
          <span className="text-xs font-medium text-muted-foreground">{sample.bookTitle}</span>
        </div>
        <div
          className="inline-flex rounded-lg bg-background/80 p-0.5 ring-1 ring-border/70"
          role="tablist"
          aria-label={t('badge')}
        >
          {SAMPLES.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={item.id === sample.id}
              onClick={() => switchSample(item)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                item.id === sample.id
                  ? 'bg-primary text-primary-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid md:grid-cols-12">
        <div className="flex flex-col justify-center p-5 sm:p-7 md:col-span-7">
          <p
            lang={sample.id}
            className="font-serif text-xl leading-[1.85] text-foreground sm:text-[22px]"
          >
            {sample.tokens.map((tok, idx) =>
              tok.gloss ? (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setSelectedIndex(idx)}
                  aria-pressed={idx === selectedIndex}
                  className={`inline cursor-pointer rounded-md px-1 py-0.5 transition-all ${
                    idx === selectedIndex
                      ? 'bg-primary/20 font-medium text-foreground ring-1 ring-primary'
                      : 'bg-[var(--primary-soft)] text-foreground hover:bg-primary/15'
                  }`}
                >
                  {tok.text}
                </button>
              ) : (
                <span key={idx}>{tok.text}</span>
              ),
            )}
          </p>
        </div>

        <div className="flex flex-col justify-between gap-4 border-t border-border/60 bg-background/45 p-5 sm:p-6 md:col-span-5 md:border-t-0 md:border-l">
          {activeWord && (
            <div data-testid="landing-demo-gloss">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-serif text-xl font-bold text-foreground">
                  {activeWord.text}
                </span>
                {activeWord.pos && (
                  <span className="rounded-full border border-border/70 bg-card px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                    {activeWord.pos}
                  </span>
                )}
              </div>
              <p className="mt-2.5 text-base font-medium text-foreground">{activeWord.gloss}</p>
              {activeWord.note && (
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  {activeWord.note}
                </p>
              )}
            </div>
          )}

          <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-3 text-xs text-muted-foreground">
            <span>{t('hint')}</span>
            <Link
              href="/books"
              className="shrink-0 font-semibold text-primary underline-offset-4 hover:underline"
            >
              {t('cta')}
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
