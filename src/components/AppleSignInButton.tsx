'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { authClient } from '@/lib/auth-client';
import { useIsNativeApp } from '@/lib/native-app';
import { writePendingInvite } from '@/lib/pending-invite';
import { useAppleLogin } from '@/lib/use-env';

/** Starts Sign in with Apple; a cancelled or refused login returns to `errorPath`. */
export default function AppleSignInButton({
  destination,
  errorPath,
  inviteCode,
  testId,
}: {
  destination: string;
  errorPath: '/login' | '/register';
  inviteCode?: string;
  testId: string;
}) {
  const t = useTranslations('auth.oauth');
  const enabled = useAppleLogin();
  const inApp = useIsNativeApp();
  if (!enabled || inApp) return null;

  async function start() {
    if (inviteCode) writePendingInvite(inviteCode);
    await authClient.signIn.social({
      provider: 'apple',
      callbackURL: `${window.location.origin}${destination}`,
      errorCallbackURL: `${window.location.origin}${errorPath}`,
    });
  }

  return (
    <Button type="button" variant="outline" className="w-full" onClick={start} data-testid={testId}>
      <AppleMark />
      {t('continue', { provider: 'Apple' })}
    </Button>
  );
}

function AppleMark() {
  return (
    <svg viewBox="0 0 24 24" className="fill-current" aria-hidden="true" data-testid="apple-mark">
      <path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45z" />
    </svg>
  );
}
