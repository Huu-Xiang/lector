'use client';
import { useSearchParams } from 'next/navigation';
import { nativeReturnPath, hardNavigate } from '@/lib/app-routes';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { authenticateNative, type NativeAuthIntent } from '@/lib/native-session';

export default function NativeAccountEntry({ intent }: { intent: NativeAuthIntent }) {
  const t = useTranslations('auth');
  const native = useTranslations('nativeBundle');
  const params = useSearchParams();
  const next = nativeReturnPath(params.get('next')) ?? '/';
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div
      className="mx-auto flex min-h-48 max-w-sm flex-col justify-center gap-4 p-6"
      data-testid="native-account-entry"
    >
      <p className="text-sm text-muted-foreground">{t('native.description')}</p>
      <p className="text-sm text-muted-foreground">{native('signInNeedsConnection')}</p>
      <Button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setFailed(false);
          try {
            if (await authenticateNative(intent)) hardNavigate(next, true);
          } catch {
            setFailed(true);
          } finally {
            setBusy(false);
          }
        }}
      >
        {t('native.continue')}
      </Button>
      {failed && <p role="alert">{t('oauth.errFailed')}</p>}
    </div>
  );
}
