'use client';

import NativeAccountEntry from '@/components/NativeAccountEntry';
import { isLocalNative } from '@/lib/native-session';

import { Suspense, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import NativeAuthHeading from '@/components/NativeAuthHeading';
import { Label } from '@/components/ui/label';
import { authClient } from '@/lib/auth-client';
import { authHref, sanitizeAuthReturnPath } from '@/lib/auth-return';

/**
 * Second step of a 2FA sign-in. The password step answered with
 * twoFactorRedirect and set a short-lived challenge cookie (10 min) instead
 * of a session; verifying a TOTP or backup code here turns that challenge
 * into the session. Reached only via the login page — a cold visit has no
 * challenge cookie and any code is refused, so the page just sends those
 * visitors back to sign in.
 */
export default function TwoFactorPage() {
  if (isLocalNative()) return <NativeAccountEntry intent="login" />;
  return (
    <Suspense fallback={null}>
      <TwoFactorForm />
    </Suspense>
  );
}

function TwoFactorForm() {
  const t = useTranslations('auth.twoFactor');
  const router = useRouter();
  const params = useSearchParams();
  const returnPath = sanitizeAuthReturnPath(params.get('next'));
  const destination = returnPath ?? '/';
  const [code, setCode] = useState('');
  const [trustDevice, setTrustDevice] = useState(false);
  const [useBackup, setUseBackup] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);

    const trimmed = code.trim();
    const { error } = useBackup
      ? await authClient.twoFactor.verifyBackupCode({ code: trimmed, trustDevice })
      : await authClient.twoFactor.verifyTotp({ code: trimmed, trustDevice });

    if (!error) {
      router.replace(destination);
      return;
    }

    setSubmitting(false);
    if (error.code === 'INVALID_TWO_FACTOR_COOKIE') {
      toast.error(t('errExpired'));
      router.replace(authHref('/login', returnPath));
      return;
    }
    if (
      error.code === 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE' ||
      error.code === 'ACCOUNT_TEMPORARILY_LOCKED'
    ) {
      toast.error(t('errLocked'));
      return;
    }
    toast.error(useBackup ? t('errBackup') : t('errTotp'));
  }

  function toggleMode() {
    setUseBackup((b) => !b);
    setCode('');
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <NativeAuthHeading className="text-lg font-semibold text-foreground">
        {t('title')}
      </NativeAuthHeading>
      <p className="text-sm text-muted-foreground">
        {useBackup ? t('introBackup') : t('introTotp')}
      </p>

      <div className="space-y-2">
        <Label htmlFor="totp-code">{useBackup ? t('labelBackup') : t('labelTotp')}</Label>
        <Input
          id="totp-code"
          type="text"
          required
          autoFocus
          autoComplete="one-time-code"
          inputMode={useBackup ? 'text' : 'numeric'}
          pattern={useBackup ? undefined : '[0-9]{6}'}
          maxLength={useBackup ? 32 : 6}
          placeholder={useBackup ? t('placeholderBackup') : '123456'}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          data-testid="twofactor-code"
        />
      </div>

      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-foreground">
        <input
          type="checkbox"
          className="size-[20px] shrink-0 rounded accent-primary"
          checked={trustDevice}
          onChange={(e) => setTrustDevice(e.target.checked)}
          data-testid="twofactor-trust-device"
        />
        {t('trust')}
      </label>

      <Button
        type="submit"
        className="w-full"
        disabled={submitting || code.trim().length === 0}
        data-testid="twofactor-submit"
      >
        {submitting ? t('verifying') : t('verify')}
      </Button>

      <button
        type="button"
        onClick={toggleMode}
        className="w-full text-center text-sm font-medium text-primary hover:underline"
        data-testid="twofactor-toggle-backup"
      >
        {useBackup ? t('useTotp') : t('useBackup')}
      </button>

      <p className="text-center text-sm text-muted-foreground">
        <Link
          href={authHref('/login', returnPath)}
          className="font-medium text-primary hover:underline"
        >
          {t('backToSignIn')}
        </Link>
      </p>
    </form>
  );
}
