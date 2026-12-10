import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/image', () => ({
  default: (props: Record<string, unknown>) => <img {...props} alt="" />,
}));
vi.mock('next-intl', () => ({
  useLocale: () => 'zh-CN',
  useTranslations: (ns?: string) => (key: string) => `${ns ?? 'root'}.${key}`,
}));
vi.mock('@/lib/account-session', () => ({
  useAccountSession: () => ({ data: null }),
}));
vi.mock('@/components/landing-demo/LandingDemo', () => ({
  default: ({
    initialSet,
    hideCta,
  }: {
    initialSet: string;
    fromCookie: boolean;
    hideCta?: boolean;
  }) => (
    <div data-testid="landing-demo" data-set={initialSet} data-hide-cta={hideCta ? '1' : '0'} />
  ),
}));

import WelcomePage from './page';

it('renders the interactive LandingDemo on /welcome with hideCta and locale-matched set', () => {
  const html = renderToStaticMarkup(<WelcomePage />);
  expect(html).toContain('data-testid="native-welcome"');
  expect(html).toContain('data-testid="landing-demo"');
  expect(html).toContain('data-set="zh"');
  expect(html).toContain('data-hide-cta="1"');
});
