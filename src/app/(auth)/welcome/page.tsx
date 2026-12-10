'use client';

import { useAccountSession } from '@/lib/account-session';

import { Suspense, useEffect } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { ArrowRight } from 'lucide-react';
import styles from './welcome.module.css';
import { buttonVariants } from '@/components/ui/button';
import { authHref, sanitizeAuthReturnPath } from '@/lib/auth-return';
import { cn } from '@/lib/utils';
import LandingDemo from '@/components/landing-demo/LandingDemo';
import { demoSetFor } from '@/components/landing-demo/demo-language';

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
  const locale = useLocale();
  const router = useRouter();
  const params = useSearchParams();
  const next = sanitizeAuthReturnPath(params.get('next'));
  const { data: session } = useAccountSession();

  useEffect(() => {
    if (session) router.replace(next ?? '/');
  }, [session, next, router]);

  return (
    <main className={styles.welcome} data-testid="native-welcome">
      <div className={styles.brand}>
        <Image src="/logo.png" alt="" width={32} height={32} className="rounded-lg" />
        {common('appName')}
      </div>

      <div className={styles.intro}>
        <h1>{t('welcome.title')}</h1>
        <p>{t('welcome.description')}</p>
      </div>

      <div className={styles.preview}>
        <LandingDemo
          initialSet={demoSetFor([locale])}
          fromCookie
          hideCta
          className={styles.demoCard}
        />
      </div>

      <div className={styles.actions}>
        <Link
          href={authHref('/register', next)}
          className={cn(buttonVariants({ size: 'lg' }), styles.start)}
        >
          {t('register.submit')}
          <ArrowRight size={18} aria-hidden="true" className="absolute end-4" />
        </Link>
        <Link
          href={authHref('/login', next)}
          className={cn(buttonVariants({ variant: 'ghost', size: 'lg' }), styles.signIn)}
        >
          {t('login.title')}
        </Link>
      </div>
    </main>
  );
}
