'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { authHref } from '@/lib/auth-return';
import { authClient } from '@/lib/auth-client';
import { Spinner } from '@/components/ui/spinner';

export default function AppAuthPage() {
  return (
    <Suspense>
      <StartAuthentication />
    </Suspense>
  );
}

function StartAuthentication() {
  const params = useSearchParams();
  const t = useTranslations('auth');
  const challenge = params.get('challenge') ?? '';
  const cancelled = params.has('error');
  const transport = params.get('transport');
  const intent = params.get('intent') ?? 'oidc';
  const started = useRef(false);
  const [failed, setFailed] = useState(false);
  const validIntent =
    transport !== 'device-v1' ||
    ['login', 'register', 'reset', 'oidc', 'apple', 'mfa', 'delete'].includes(intent);

  useEffect(() => {
    if (cancelled) return;
    if (started.current || !/^[a-f0-9]{64}$/.test(challenge)) return;
    started.current = true;
    const origin = window.location.origin;
    if (transport === 'device-v1' && intent !== 'oidc') {
      if (!['login', 'register', 'reset', 'mfa', 'delete'].includes(intent)) return;
      const next = `/app-auth/complete?${new URLSearchParams({ challenge, transport, intent })}`;
      const route =
        intent === 'register' ? '/register' : intent === 'reset' ? '/reset-password' : '/login';
      void authClient
        .signOut()
        .then(() => window.location.replace(authHref(route, next)))
        .catch(() => setFailed(true));
      return;
    }
    if (intent === 'apple') {
      void authClient.signIn
        .social({
          provider: 'apple',
          callbackURL: `${origin}/app-auth/complete?${new URLSearchParams({ challenge, ...(transport === 'device-v1' ? { transport, intent } : {}) })}`,
          errorCallbackURL: `${origin}/app-auth?error=sign-in`,
        })
        .then(({ error }) => {
          if (error) setFailed(true);
        })
        .catch(() => setFailed(true));
      return;
    }
    void authClient.signIn
      .oauth2({
        providerId: 'oidc',
        callbackURL: `${origin}/app-auth/complete?${new URLSearchParams({ challenge, ...(transport === 'device-v1' ? { transport, intent } : {}) })}`,
        errorCallbackURL: `${origin}/app-auth?error=sign-in`,
      })
      .then(({ error }) => {
        if (error) setFailed(true);
      })
      .catch(() => setFailed(true));
  }, [challenge, cancelled, transport, intent]);

  return (
    <main className="grid min-h-[70svh] place-items-center px-6">
      {failed || cancelled || !validIntent || !/^[a-f0-9]{64}$/.test(challenge) ? (
        <p role="alert">{t('oauth.errFailed')}</p>
      ) : (
        <Spinner label={t('loadingAuth')} />
      )}
    </main>
  );
}
