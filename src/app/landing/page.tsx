import type { Metadata } from 'next';
import Image from 'next/image';
import { cookies, headers } from 'next/headers';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { BookOpen, Languages, Repeat, PenLine, Layers } from 'lucide-react';
import LandingDemo from '@/components/landing-demo/LandingDemo';
import { demoSetForRequest } from '@/components/landing-demo/demo-language';
import JsonLd from '@/components/JsonLd';
import LegalLinks from '@/components/LegalLinks';
import PublicLink from '@/components/PublicLink';
import WelcomeOfferNote from '@/components/WelcomeOfferNote';
import { LANGUAGES, NATIVE_LANGUAGES } from '@/lib/languages';
import { PUBLIC_BOOK_LANGUAGES, publicLibraryCounts } from '@/lib/public-books';
import { LOCALE_COOKIE, UI_LOCALES } from '@/i18n/locales';
import { LANDING_ROOT_ID } from '@/lib/api-base';
import NativeAppRedirect from '@/components/NativeAppRedirect';
import LandingReaderDemo from '@/components/LandingReaderDemo';
import { READFOX_LOCALE_HEADER } from '@/lib/public-locale';
import { publicAlternatesForRequest } from '@/lib/public-locale.server';
import {
  buildOrganizationJsonLd,
  buildPublicTwitter,
  buildWebsiteJsonLd,
  withPublicOg,
} from '@/lib/site-seo';

export async function generateMetadata(): Promise<Metadata> {
  const [t, { alternates, canonicalUrl }] = await Promise.all([
    getTranslations('landing'),
    publicAlternatesForRequest('/'),
  ]);
  const title = t('metaTitle');
  const description = t('metaDescription');
  return {
    title,
    description,
    alternates,
    openGraph: withPublicOg({
      title,
      description,
      url: canonicalUrl,
      siteName: 'Readfox',
      type: 'website',
    }),
    twitter: buildPublicTwitter(title, description),
  };
}

const features = [
  { key: 'read', icon: BookOpen },
  { key: 'tap', icon: Languages },
  { key: 'vocab', icon: Layers },
  { key: 'srs', icon: Repeat },
  { key: 'write', icon: PenLine },
] as const;

export default async function LandingPage() {
  const [t, locale, store, requestHeaders, { canonicalUrl }] = await Promise.all([
    getTranslations('landing'),
    getLocale(),
    cookies(),
    headers(),
    publicAlternatesForRequest('/'),
  ]);
  const demo = demoSetForRequest(
    requestHeaders.get(READFOX_LOCALE_HEADER) ?? store.get(LOCALE_COOKIE)?.value,
    requestHeaders.get('accept-language'),
  );
  const names = new Intl.DisplayNames([locale], { type: 'language' });
  const libraryCounts = publicLibraryCounts();
  const totalBooks = libraryCounts.reduce((total, entry) => total + entry.count, 0);
  const flags = { en: '🇬🇧', fr: '🇫🇷', ko: '🇰🇷', es: '🇪🇸', zh: '🇨🇳' };
  const soonCount = Object.keys(LANGUAGES).length - PUBLIC_BOOK_LANGUAGES.length;
  const softwareLd = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'Readfox',
    url: canonicalUrl,
    inLanguage: locale,
    applicationCategory: 'EducationalApplication',
    operatingSystem: 'Web, iOS',
    description: t('metaDescription'),
    image: 'https://readfox.app/og.png',
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    publisher: { '@id': 'https://readfox.app/#organization' },
  };
  return (
    <div id={LANDING_ROOT_ID} className="min-h-screen w-full bg-background">
      <NativeAppRedirect to="/login" />
      <JsonLd data={softwareLd} />
      <JsonLd data={buildOrganizationJsonLd()} />
      <JsonLd data={buildWebsiteJsonLd(canonicalUrl, locale)} />
      <WelcomeOfferNote variant="bar" />
      <header className="mx-auto flex w-full max-w-5xl items-center justify-between gap-3 px-4 py-4 sm:py-5">
        <PublicLink href="/" className="flex shrink-0 items-center gap-2" title="Readfox">
          <Image src="/logo.png" alt="" width={32} height={32} className="shrink-0 rounded" />
          <span className="text-lg font-extrabold tracking-tight text-foreground">Readfox</span>
        </PublicLink>
        <nav className="flex items-center gap-2.5 text-xs sm:gap-4 sm:text-sm">
          <PublicLink
            href="/books"
            className="font-medium whitespace-nowrap text-foreground hover:underline"
          >
            {t('freeBooks')}
          </PublicLink>
          <PublicLink
            href="/pricing"
            className="hidden font-medium whitespace-nowrap text-foreground hover:underline sm:inline"
          >
            {t('pricing')}
          </PublicLink>
          <Link
            href="/login"
            className="font-medium whitespace-nowrap text-foreground hover:underline"
          >
            {t('signIn')}
          </Link>
          <Link
            href="/register"
            className="rounded-lg bg-primary px-2.5 py-1.5 font-semibold whitespace-nowrap text-primary-foreground hover:opacity-90 sm:px-3"
          >
            {t('getStarted')}
          </Link>
        </nav>
      </header>

      <main className="space-y-10 pb-14 sm:space-y-14 sm:pb-20">
        <section className="mx-auto grid w-full max-w-5xl items-center gap-10 px-4 pt-10 sm:grid-cols-2 sm:pt-16">
          <div>
            <h1 className="text-4xl leading-[1.12] font-bold tracking-tight text-foreground sm:text-5xl">
              {t('heroTitle')}
            </h1>
            <p className="mt-4 text-base leading-relaxed text-muted-foreground sm:text-lg">
              {t('heroBody')}
            </p>
            <div className="mt-7 flex flex-wrap gap-3">
              <Link
                href="/register"
                className="rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground shadow-2xs transition-opacity hover:opacity-90 sm:text-base"
              >
                {t('createAccount')}
              </Link>
              <PublicLink
                href="/books"
                className="rounded-xl border border-border/90 bg-card/60 px-5 py-2.5 text-sm font-semibold text-foreground transition-colors hover:bg-accent sm:text-base"
              >
                {t('freeBooks')}
              </PublicLink>
            </div>
            <p className="mt-4 text-sm text-muted-foreground">
              <PublicLink
                href="/vocab-test"
                data-testid="landing-vocab-test-link"
                className="font-medium text-primary underline-offset-4 hover:underline"
              >
                {t('vocabTest')}
              </PublicLink>
            </p>
          </div>
          <LandingDemo initialSet={demo.id} fromCookie={demo.fromCookie} />
        </section>

        <section className="mx-auto w-full max-w-5xl px-4">
          <LandingReaderDemo />
        </section>

        <section
          className="mx-auto w-full max-w-5xl px-4"
          aria-labelledby="free-library-title"
          data-testid="landing-library-showcase"
        >
          <div className="rounded-2xl border border-border/80 bg-card p-5 shadow-xs sm:p-7">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h2
                  id="free-library-title"
                  className="text-xl font-bold tracking-tight text-foreground sm:text-2xl"
                >
                  {t('libraryShowcase.title', { count: totalBooks })}
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">{t('libraryShowcase.body')}</p>
              </div>
              <PublicLink
                href="/books"
                className="inline-flex shrink-0 items-center gap-1.5 self-start rounded-full border border-border/80 bg-background/80 px-3 py-1 text-xs font-medium text-primary transition-colors hover:border-primary/40 hover:bg-background sm:self-auto"
              >
                <span className="size-1.5 rounded-full bg-primary" aria-hidden="true" />
                {t('libraryShowcase.updates')}
              </PublicLink>
            </div>

            <ul className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-5">
              {libraryCounts.map(({ language, count }) => (
                <li key={language}>
                  <PublicLink
                    href={`/books/${language}`}
                    className="group flex h-full flex-col justify-between rounded-xl border border-border/70 bg-background/70 px-3.5 py-3 transition-all hover:-translate-y-0.5 hover:border-primary/40 hover:bg-background hover:shadow-xs"
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-base leading-none" aria-hidden="true">
                        {flags[language]}
                      </span>
                      <span className="truncate text-sm font-medium text-foreground group-hover:text-primary">
                        {names.of(language) ?? language}
                      </span>
                    </div>
                    <p className="mt-2 text-xs font-medium text-muted-foreground tabular-nums">
                      <span className="text-base font-bold text-foreground">{count}</span>{' '}
                      {t('libraryShowcase.books', { count }).replace(String(count), '').trim()}
                    </p>
                  </PublicLink>
                </li>
              ))}
            </ul>

            <div
              className="mt-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-border/60 pt-3.5 text-xs text-muted-foreground"
              data-testid="landing-languages"
            >
              <span>
                {t('languagesUi', {
                  ui: UI_LOCALES.map((l) => l.native).join(' / '),
                  count: NATIVE_LANGUAGES.length,
                })}
              </span>
              <span className="font-medium text-foreground/75">
                {t('languagesSoon', { count: soonCount })}
              </span>
            </div>
          </div>
        </section>

        <section className="mx-auto w-full max-w-5xl px-4" aria-labelledby="features">
          <h2
            id="features"
            className="mb-5 text-xl font-bold tracking-tight text-foreground sm:text-2xl"
          >
            {t('howTitle')}
          </h2>
          <ul className="grid gap-3.5 sm:grid-cols-6">
            {features.map(({ key, icon: Icon }, idx) => (
              <li
                key={key}
                className={`rounded-2xl border border-border/80 bg-card p-5 transition-colors hover:border-border ${
                  idx < 3 ? 'sm:col-span-2' : 'sm:col-span-3'
                }`}
              >
                <div className="mb-3 inline-flex size-9 items-center justify-center rounded-xl bg-[var(--primary-soft)] text-primary">
                  <Icon className="h-4.5 w-4.5" aria-hidden="true" />
                </div>
                <h3 className="text-base font-semibold text-foreground">
                  {t(`features.${key}.title`)}
                </h3>
                <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                  {t(`features.${key}.body`)}
                </p>
              </li>
            ))}
          </ul>
        </section>

        <section className="mx-auto w-full max-w-5xl px-4">
          <div className="rounded-2xl border border-border/80 bg-card/70 p-6">
            <h2 className="text-lg font-bold tracking-tight text-foreground">{t('openTitle')}</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
              {t.rich('openBody', {
                privacy: (chunks) => (
                  <PublicLink
                    href="/privacy"
                    className="underline underline-offset-4 hover:text-foreground"
                  >
                    {chunks}
                  </PublicLink>
                ),
              })}
            </p>
          </div>
        </section>
      </main>

      <footer className="px-4 pb-10">
        <LegalLinks />
      </footer>
    </div>
  );
}
