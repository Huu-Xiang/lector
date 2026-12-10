'use client';

import NativeAccountEntry from '@/components/NativeAccountEntry';
import { isLocalNative } from '@/lib/native-session';

import { useAccountSession } from '@/lib/account-session';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import NativeAuthHeading from '@/components/NativeAuthHeading';
import { Label } from '@/components/ui/label';
import TurnstileWidget, { turnstileSiteKey } from '@/components/TurnstileWidget';
import { authClient } from '@/lib/auth-client';
import { authHref, sanitizeAuthReturnPath } from '@/lib/auth-return';
import { bindVocabReportEmail } from '@/lib/vocab-report-draft';
import OidcSignInButton from '@/components/OidcSignInButton';
import AppleSignInButton from '@/components/AppleSignInButton';
import { readPendingInvite } from '@/lib/pending-invite';
import { useOAuthErrorToast } from '@/lib/use-oauth-error';
import { useGithubLogin } from '@/lib/use-env';
import { useIsNativeApp } from '@/lib/native-app';
import { forgetLocalData } from '@/lib/sign-out';

export default function LoginPage() {
  if (isLocalNative()) return <NativeAccountEntry intent="login" />;
  return (
    <Suspense fallback={null}>
      <LoginForm />
    </Suspense>
  );
}

function LoginForm() {
  const t = useTranslations('auth.login');
  const router = useRouter();
  const params = useSearchParams();
  const { data: session, isPending, error: sessionError } = useAccountSession();
  const inApp = useIsNativeApp();
  const githubEnabled = useGithubLogin();
  useOAuthErrorToast();
  // Backstop for signOutAndForget: expiry and account deletion also end here signed out.
  // A failed session check (offline, server restart) is not a sign-out.
  const signedOut = !isPending && !session && (!sessionError || sessionError.status === 401);
  useEffect(() => {
    if (signedOut) void forgetLocalData();
  }, [signedOut]);
  const returnPath = sanitizeAuthReturnPath(params.get('next'));
  const destination = returnPath ?? '/';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [captchaToken, setCaptchaToken] = useState('');
  // Turnstile tokens are single-use: bump the key after a failed submit so
  // the widget remounts and issues a fresh one.
  const [captchaRound, setCaptchaRound] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [unverifiedEmail, setUnverifiedEmail] = useState<string | null>(null);

  // Signed in already (or just now) → the requested plan, or into the app.
  useEffect(() => {
    if (!isPending && session) router.replace(destination);
  }, [destination, isPending, session, router]);

  function captchaHeaders(): Record<string, string> {
    return captchaToken ? { 'x-captcha-response': captchaToken } : {};
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setUnverifiedEmail(null);

    const { data, error } = await authClient.signIn.email({
      email,
      password,
      fetchOptions: { headers: captchaHeaders() },
    });

    if (!error) {
      bindVocabReportEmail(returnPath, email);
      // A 2FA-enrolled account answers with a challenge instead of a session —
      // the TOTP code on /two-factor completes the sign-in.
      if (data && 'twoFactorRedirect' in data && data.twoFactorRedirect) {
        router.replace(authHref('/two-factor', returnPath));
      } else {
        router.replace(destination);
      }
      return;
    }

    setSubmitting(false);
    setCaptchaToken('');
    setCaptchaRound((r) => r + 1);
    if (error.code === 'EMAIL_NOT_VERIFIED') {
      setUnverifiedEmail(email);
      return;
    }
    toast.error(error.status === 401 ? t('errInvalid') : (error.message ?? t('errFailed')));
  }

  async function resendVerification() {
    if (!unverifiedEmail) return;
    const { error } = await authClient.sendVerificationEmail({
      email: unverifiedEmail,
      callbackURL: `${window.location.origin}${destination}`,
      fetchOptions: { headers: captchaHeaders() },
    });
    setCaptchaToken('');
    setCaptchaRound((r) => r + 1);
    if (error) toast.error(error.message ?? t('errResend'));
    else {
      bindVocabReportEmail(returnPath, unverifiedEmail);
      toast.success(t('resent'));
    }
  }

  async function handleGithub() {
    await authClient.signIn.social({
      provider: 'github',
      callbackURL: `${window.location.origin}${destination}`,
    });
  }

  return (
    <form onSubmit={handleSubmit} className={inApp ? 'space-y-3' : 'space-y-4'}>
      <NativeAuthHeading
        className={
          inApp ? 'text-2xl font-bold text-foreground' : 'text-lg font-semibold text-foreground'
        }
      >
        {t('title')}
      </NativeAuthHeading>

      {params.get('deleted') === '1' && (
        <div
          className="rounded-lg border border-border bg-[var(--primary-soft)] p-3 text-sm text-foreground"
          data-testid="login-deleted-notice"
        >
          {t('deleted')}
        </div>
      )}

      {unverifiedEmail && (
        <div
          className="rounded-lg border border-border bg-[var(--primary-soft)] p-3 text-sm text-foreground"
          data-testid="login-unverified-notice"
        >
          <p>
            {t.rich('unverified', {
              email: unverifiedEmail,
              b: (chunks) => <span className="font-medium">{chunks}</span>,
            })}
          </p>
          <button
            type="button"
            onClick={resendVerification}
            disabled={!!turnstileSiteKey() && !captchaToken}
            className="mt-1 inline-flex min-h-11 items-center font-medium text-primary hover:underline active:opacity-60 disabled:opacity-50"
          >
            {t('resend')}
          </button>
        </div>
      )}

      <div className="space-y-2">
        <Label htmlFor="email">{t('email')}</Label>
        <Input
          id="email"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          data-testid="login-email"
        />
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label htmlFor="password">{t('password')}</Label>
          <Link
            href={authHref('/reset-password', returnPath)}
            className="inline-flex min-h-11 items-center text-xs text-primary hover:underline active:opacity-60"
          >
            {t('forgot')}
          </Link>
        </div>
        <Input
          id="password"
          type="password"
          required
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          data-testid="login-password"
        />
      </div>

      <TurnstileWidget key={captchaRound} onToken={setCaptchaToken} />

      <Button
        type="submit"
        className="w-full"
        disabled={submitting || (!!turnstileSiteKey() && !captchaToken)}
        data-testid="login-submit"
      >
        {submitting ? t('submitting') : t('submit')}
      </Button>

      {githubEnabled && !inApp && (
        <Button
          type="button"
          variant="outline"
          className="w-full"
          onClick={handleGithub}
          data-testid="login-github"
        >
          {t('github')}
        </Button>
      )}

      <OidcSignInButton
        destination={destination}
        errorPath="/login"
        inviteCode={readPendingInvite()}
        testId="login-oidc"
      />

      <AppleSignInButton
        destination={destination}
        errorPath="/login"
        inviteCode={readPendingInvite()}
        testId="login-apple"
      />

      <p className="text-center text-sm text-muted-foreground">
        {t('noAccount')}{' '}
        <Link
          href={authHref('/register', returnPath)}
          className="font-medium text-primary hover:underline"
        >
          {t('create')}
        </Link>
      </p>
    </form>
  );
}
