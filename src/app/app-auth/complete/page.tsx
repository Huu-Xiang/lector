'use client';

import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { apiUrl } from '@/lib/api-base';
import DeleteAccount from '@/app/(app)/settings/components/DeleteAccount';
import TwoFactorSettings from '@/app/(app)/settings/components/TwoFactorSettings';
import { Button } from '@/components/ui/button';

export default function CompleteAppAuthPage() {
  return (
    <Suspense>
      <CompleteAuthentication />
    </Suspense>
  );
}

function CompleteAuthentication() {
  const t = useTranslations('auth.oauth');
  const params = useSearchParams();
  const challenge = params.get('challenge') ?? '';
  const transport = params.get('transport');
  const intent = params.get('intent');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function finish() {
    setBusy(true);
    setFailed(false);
    try {
      const response = await fetch(apiUrl('/api/auth/native-auth/finish'), {
        method: 'POST',
        body: '{}',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'x-readfox-auth-challenge': challenge,
          ...(transport === 'device-v1' ? { 'x-readfox-auth-transport': transport } : {}),
        },
      });
      if (!response.ok) throw new Error('Authentication unavailable');
      const { code } = await response.json();
      if (typeof code !== 'string' || !/^[a-f0-9]{64}$/.test(code)) throw new Error('Invalid code');
      window.location.replace(
        `readfox://auth-complete?${new URLSearchParams({ code, ...(transport === 'device-v1' ? { state: challenge, transport } : {}) })}`,
      );
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-[70svh] max-w-sm flex-col justify-center gap-4 px-6">
      {transport === 'device-v1' && intent === 'mfa' && <TwoFactorSettings />}
      {transport === 'device-v1' && intent === 'delete' && (
        <DeleteAccount callbackURL={`/app-auth/deleted?state=${challenge}`} />
      )}
      <Button disabled={busy || !/^[a-f0-9]{64}$/.test(challenge)} onClick={() => void finish()}>
        {t('returnToApp')}
      </Button>
      {failed && (
        <p role="alert" className="text-sm text-destructive">
          {t('errFailed')}
        </p>
      )}
    </main>
  );
}
