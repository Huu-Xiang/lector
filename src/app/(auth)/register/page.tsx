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
import PasswordMeter from '@/components/PasswordMeter';
import { authClient } from '@/lib/auth-client';
import { authHref, sanitizeAuthReturnPath } from '@/lib/auth-return';
import { bindVocabReportEmail } from '@/lib/vocab-report-draft';
import { meetsRules } from '@/lib/password-strength';
import { readPendingInvite, writePendingInvite } from '@/lib/pending-invite';
import { parseBookRef, writePendingBook } from '@/lib/pending-book';
import { useAppleLogin, useInviteRequired, useOidcLogin } from '@/lib/use-env';
import WelcomeOfferNote from '@/components/WelcomeOfferNote';
import OidcSignInButton from '@/components/OidcSignInButton';
import AppleSignInButton from '@/components/AppleSignInButton';
import { useOAuthErrorToast } from '@/lib/use-oauth-error';
import { useIsNativeApp } from '@/lib/native-app';

const RESEND_WAIT_MS = 60_000;

export default function RegisterPage() {
  if (isLocalNative()) return <NativeAccountEntry intent="register" />;
  return (
    <Suspense fallback={null}>
      <RegisterForm />
    </Suspense>
  );
}

function RegisterForm() {
  const t = useTranslations('auth.register');
  const router = useRouter();
  const params = useSearchParams();
  const { data: session, isPending } = useAccountSession();
  const returnPath = sanitizeAuthReturnPath(params.get('next'));
  const destination = returnPath ?? '/';
  useOAuthErrorToast();

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const inviteRequired = useInviteRequired();
  const [invite, setInvite] = useState(() => params.get('invite') ?? '');
  const [captchaToken, setCaptchaToken] = useState('');
  const [captchaRound, setCaptchaRound] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [resending, setResending] = useState(false);
  const [resendWait, setResendWait] = useState(false);
  const oidcLogin = useOidcLogin();
  const appleLogin = useAppleLogin();
  // With required invites the provider button stays under the invite field it reads.
  const inApp = useIsNativeApp();
  const oidcFirst = (oidcLogin || appleLogin) && !inviteRequired && !inApp;

  /* eslint-disable react-hooks/set-state-in-effect -- restore a code saved before a reload */
  useEffect(() => {
    if (!params.get('invite')) setInvite((current) => current || readPendingInvite());
  }, [params]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    const book = parseBookRef(params.get('book'));
    if (book) writePendingBook(book);
  }, [params]);

  useEffect(() => {
    if (!isPending && session) router.replace(destination);
  }, [destination, isPending, session, router]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    if (!meetsRules(password)) {
      toast.error(t('errWeak'));
      return;
    }
    if (password !== confirm) {
      toast.error(t('errMismatch'));
      return;
    }
    setSubmitting(true);

    const { error } = await authClient.signUp.email({
      name: name.trim() || email.split('@')[0],
      email,
      password,
      // Absolute: the verification link lives on the API origin and redirects
      // here after confirming; a bare '/' would resolve against the API.
      callbackURL: `${window.location.origin}${destination}`,
      fetchOptions: {
        headers: {
          ...(captchaToken ? { 'x-captcha-response': captchaToken } : {}),
          ...(invite.trim() ? { 'x-invite-code': invite.trim() } : {}),
        },
      },
    });

    setSubmitting(false);
    if (error) {
      setCaptchaToken('');
      setCaptchaRound((r) => r + 1);
      toast.error(
        error.message === 'invite_required'
          ? t('errInviteRequired')
          : error.code === 'EMAIL_DISPOSABLE'
            ? t('errEmailDisposable')
            : error.code === 'EMAIL_ALIAS_TAKEN'
              ? t('errEmailAlias')
              : (error.message ?? t('errFailed')),
      );
      return;
    }
    bindVocabReportEmail(returnPath, email);
    writePendingInvite(invite.trim());
    setCaptchaToken('');
    setCaptchaRound((r) => r + 1);
    setSentTo(email);
  }

  async function resendVerification() {
    if (!sentTo || resending) return;
    setResending(true);
    const { error } = await authClient.sendVerificationEmail({
      email: sentTo,
      callbackURL: `${window.location.origin}${destination}`,
      fetchOptions: { headers: captchaToken ? { 'x-captcha-response': captchaToken } : {} },
    });
    setResending(false);
    setCaptchaToken('');
    setCaptchaRound((r) => r + 1);
    if (error) {
      toast.error(error.message ?? t('errResend'));
      return;
    }
    toast.success(t('resent'));
    setResendWait(true);
    window.setTimeout(() => setResendWait(false), RESEND_WAIT_MS);
  }

  if (sentTo) {
    return (
      <div className="space-y-4" data-testid="register-check-email">
        <NativeAuthHeading className="text-lg font-semibold text-foreground">
          {t('checkTitle')}
        </NativeAuthHeading>
        <p className="text-sm text-muted-foreground">
          {t.rich('checkBody', {
            email: sentTo,
            b: (chunks) => <span className="font-medium text-foreground">{chunks}</span>,
          })}
        </p>
        <Button className="w-full" onClick={() => router.push(authHref('/login', returnPath))}>
          {t('goSignIn')}
        </Button>
        <p className="text-sm text-muted-foreground">{t('checkHint')}</p>
        <TurnstileWidget key={captchaRound} onToken={setCaptchaToken} />
        <Button
          type="button"
          variant="outline"
          className="w-full"
          onClick={() => void resendVerification()}
          disabled={resending || resendWait || (!!turnstileSiteKey() && !captchaToken)}
          data-testid="register-resend"
        >
          {t('resend')}
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <NativeAuthHeading className="text-lg font-semibold text-foreground">
        {t('title')}
      </NativeAuthHeading>
      <WelcomeOfferNote hideLink />

      {oidcFirst && (
        <>
          <OidcSignInButton
            destination={destination}
            errorPath="/register"
            inviteCode={invite.trim()}
            testId="register-oidc"
          />
          <AppleSignInButton
            destination={destination}
            errorPath="/register"
            inviteCode={invite.trim()}
            testId="register-apple"
          />
          <div
            className="flex items-center gap-3 text-xs text-muted-foreground"
            data-testid="register-or-email"
          >
            <span className="h-px flex-1 bg-border" />
            {t('orEmail')}
            <span className="h-px flex-1 bg-border" />
          </div>
        </>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="name">{t('name')}</Label>
          <Input
            id="name"
            autoComplete="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            data-testid="register-name"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="email">{t('email')}</Label>
          <Input
            id="email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            data-testid="register-email"
          />
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="password">{t('password')}</Label>
          <Input
            id="password"
            type="password"
            required
            minLength={8}
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            data-testid="register-password"
          />
        </div>

        <div className="md:order-last md:col-span-2">
          <PasswordMeter password={password} />
        </div>

        <div className="space-y-2">
          <Label htmlFor="confirm-password">{t('confirmPassword')}</Label>
          <Input
            id="confirm-password"
            type="password"
            required
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            aria-invalid={confirm.length > 0 && confirm !== password}
            data-testid="register-confirm-password"
          />
          {confirm.length > 0 && (
            <p
              className={`text-xs ${confirm === password ? 'text-primary' : 'text-destructive'}`}
              data-testid="register-confirm-hint"
            >
              {confirm === password ? t('matches') : t('errMismatch')}
            </p>
          )}
        </div>
      </div>

      <div className="grid items-start gap-4 md:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="invite">
            {t('invite')} {inviteRequired ? t('inviteRequired') : t('inviteOptional')}
          </Label>
          <Input
            id="invite"
            autoComplete="off"
            required={inviteRequired}
            maxLength={64}
            value={invite}
            onChange={(e) => setInvite(e.target.value)}
            data-testid="register-invite"
          />
          <p className="text-xs text-muted-foreground">{t('inviteHint')}</p>
        </div>

        <TurnstileWidget key={captchaRound} onToken={setCaptchaToken} />
      </div>

      <Button
        type="submit"
        className="w-full"
        disabled={
          submitting ||
          !meetsRules(password) ||
          password !== confirm ||
          (!!turnstileSiteKey() && !captchaToken)
        }
        data-testid="register-submit"
      >
        {submitting ? t('submitting') : t('submit')}
      </Button>

      {!oidcFirst && (
        <>
          <OidcSignInButton
            destination={destination}
            errorPath="/register"
            inviteCode={invite.trim()}
            testId="register-oidc"
          />
          <AppleSignInButton
            destination={destination}
            errorPath="/register"
            inviteCode={invite.trim()}
            testId="register-apple"
          />
        </>
      )}

      <p className="text-center text-sm text-muted-foreground">
        {t('haveAccount')}{' '}
        <Link
          href={authHref('/login', returnPath)}
          className="font-medium text-primary hover:underline"
        >
          {t('signIn')}
        </Link>
      </p>
    </form>
  );
}
