import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { ButtonHTMLAttributes } from 'react';

const state = vi.hoisted(() => ({ native: false, enabled: true }));
vi.mock('next-intl', () => ({ useTranslations: () => () => 'Continue with Apple' }));
vi.mock('@/lib/native-app', () => ({ useIsNativeApp: () => state.native }));
vi.mock('@/lib/use-env', () => ({ useAppleLogin: () => state.enabled }));
vi.mock('@/lib/auth-client', () => ({ authClient: { signIn: { social: vi.fn() } } }));
vi.mock('@/components/ui/button', () => ({
  Button: ({
    variant: _variant,
    ...props
  }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string }) => {
    void _variant;
    return <button {...props} />;
  },
}));
import AppleSignInButton from './AppleSignInButton';

it.each(['login-apple', 'register-apple'])(
  'hides %s in native local-shell mode and shows on web/ASWebAuthenticationSession',
  (testId) => {
    const render = () =>
      renderToStaticMarkup(
        <AppleSignInButton destination="/" errorPath="/login" testId={testId} />,
      );
    state.enabled = true;
    state.native = true;
    expect(render()).toBe('');
    state.native = false;
    const html = render();
    expect(html).toContain('Continue with Apple');
    expect(html).toContain('data-testid="apple-mark"');
    state.enabled = false;
    expect(render()).toBe('');
  },
);
