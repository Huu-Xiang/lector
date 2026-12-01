'use client';

import { Suspense, useState, useEffect } from 'react';
import Image from 'next/image';
import { AppLink as Link } from '@/lib/app-navigation';
import { usePathname, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ArrowRight } from 'lucide-react';
import styles from '@/app/(auth)/welcome/welcome.module.css';
import { buttonVariants } from '@/components/ui/button';
import { nativeReturnPath } from '@/lib/app-routes';
import { cn } from '@/lib/utils';
import { readStartupLessons } from '@/lib/native-startup';
import { nativeGeneration, subscribeNativeAccount } from '@/lib/native-session';
import type { OfflineLesson } from '@/lib/offline/store';
import UiLanguageSelect from '@/i18n/UiLanguageSelect';

export default function WelcomePage() {
  return (
    <Suspense>
      <Welcome />
    </Suspense>
  );
}

function Welcome() {
  const t = useTranslations('auth');
  const common = useTranslations('common');
  const native = useTranslations('nativeBundle');
  const [cached, setCached] = useState<OfflineLesson[]>([]);
  useEffect(() => {
    let stopped = false;
    const epoch = nativeGeneration();
    void readStartupLessons().then((lessons) => {
      if (!stopped && epoch === nativeGeneration()) setCached(lessons);
    });
    const unsubscribe = subscribeNativeAccount(() => {
      if (epoch !== nativeGeneration()) setCached([]);
    });
    return () => {
      stopped = true;
      unsubscribe();
    };
  }, []);
  const params = useSearchParams();
  const pathname = usePathname();
  const current = `${pathname}${params.size ? '?' + params.toString() : ''}${typeof window === 'undefined' ? '' : window.location.hash}`;
  const next = nativeReturnPath(params.get('next')) ?? nativeReturnPath(current);
  const entryHref = (route: string) =>
    next ? `${route}?${new URLSearchParams({ next }).toString()}` : route;

  return (
    <main className={styles.welcome} data-testid="native-welcome">
      <div className={styles.brand}>
        <Image src="/logo.png" alt="" width={32} height={32} className="rounded-lg" />
        {common('appName')}
      </div>

      <UiLanguageSelect />
      {cached.length > 0 && (
        <nav data-startup-usable="">
          <h2>{native('offlineReading')}</h2>
          {cached.map((lesson) => (
            <a
              className="block min-h-11"
              key={lesson.id}
              href={`/offline.html?lesson=${encodeURIComponent(lesson.id)}`}
            >
              {lesson.title}
            </a>
          ))}
        </nav>
      )}
      <div className={styles.intro}>
        <h1>{t('welcome.title')}</h1>
        <p>{t('welcome.description')}</p>
      </div>

      <div className={styles.preview}>
        <Image
          src="/library-covers/en/a-little-princess.webp"
          alt=""
          width={480}
          height={640}
          loading="eager"
          sizes="(min-width: 768px) 210px, 150px"
          className={styles.cover}
        />
        <div className={styles.sample}>
          <p className={styles.bookTitle} lang="en">
            A Little Princess
          </p>
          <blockquote lang="en">
            She sat with her feet <mark>tucked</mark> under her…
          </blockquote>
          <div className={styles.gloss}>
            <span>{t('welcome.inContext')}</span>
            <p>{t('welcome.gloss')}</p>
          </div>
        </div>
      </div>

      <div className={styles.actions}>
        <Link href="/starter/" className={buttonVariants({ variant: 'outline' })}>
          {native('readStarter')}
        </Link>
        <Link
          href={entryHref('/register')}
          className={cn(buttonVariants({ size: 'lg' }), styles.start)}
        >
          {t('register.submit')}
          <ArrowRight size={18} aria-hidden="true" className="absolute end-4" />
        </Link>
        <Link
          href={entryHref('/login')}
          className={cn(buttonVariants({ variant: 'ghost', size: 'lg' }), styles.signIn)}
        >
          {t('login.title')}
        </Link>
      </div>
    </main>
  );
}
