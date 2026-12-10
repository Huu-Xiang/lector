import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { ButtonHTMLAttributes } from 'react';

const state = vi.hoisted(() => ({ native: false, enabled: true }));
vi.mock('next-intl', () => ({ useTranslations: () => () => 'Continue with Google' }));
vi.mock('@/lib/native-app', () => ({ useIsNativeApp: () => state.native }));
vi.mock('@/lib/use-env', () => ({
  useOidcLogin: () => state.enabled,
  useOidcProviderName: () => 'Google',
}));
vi.mock('@/lib/auth-client', () => ({ authClient: { signIn: { oauth2: vi.fn() } } }));
vi.mock('@/components/ui/button', () => ({
  Button: ({
    variant: _variant,
    ...props
  }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string }) => {
    void _variant;
    return <button {...props} />;
  },
}));
import OidcSignInButton from './OidcSignInButton';

it.each(['login-oidc', 'register-oidc', 'register-oidc-first'])(
  'hides %s in native apps and preserves enabled web login',
  (testId) => {
    const render = () =>
      renderToStaticMarkup(<OidcSignInButton destination="/" errorPath="/login" testId={testId} />);
    state.enabled = true;
    state.native = true;
    expect(render()).toBe('');
    state.native = false;
    expect(render()).toContain('Continue with Google');
    state.enabled = false;
    expect(render()).toBe('');
  },
);
