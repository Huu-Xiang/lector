import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Profile } from '@/lib/leaderboard';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    `${key}${values ? `:${JSON.stringify(values)}` : ''}`,
}));
vi.mock('@/lib/leaderboard', () => ({ getProfile: vi.fn(), updateProfile: vi.fn() }));
import ProfileNameSettings, { ProfileNameForm } from './index';
const profile: Profile = {
  email: 'reader@example.test',
  name: 'Private OAuth name',
  customDisplayName: null,
  aliasNumber: 4821,
  leaderboardVisible: true,
};

describe('ProfileNameSettings', () => {
  it('shows signed-in email read-only and an empty name with an anonymous placeholder', () => {
    const html = renderToStaticMarkup(<ProfileNameForm profile={profile} />);
    expect(html).toContain('reader@example.test');
    expect(html).not.toContain('type="email"');
    expect(html).not.toContain('Private OAuth name');
    expect(html).toContain('maxLength="32"');
    expect(html).toContain('anonymousAlias:{&quot;number&quot;:4821}');
    expect(html).toContain('0/32');
    expect(html).toContain('value=""');
    expect(html).toContain('type="submit"');
  });
  it('counts Unicode code points and keeps existing public nickname editable', () => {
    const html = renderToStaticMarkup(
      <ProfileNameForm profile={{ ...profile, customDisplayName: '🦊狐' }} />,
    );
    expect(html).toContain('2/32');
    expect(html).toContain('value="🦊狐"');
  });
  it('rejects invalid stored names beyond the limit without offering save', () => {
    const html = renderToStaticMarkup(
      <ProfileNameForm profile={{ ...profile, customDisplayName: 'x'.repeat(33) }} />,
    );
    expect(html).toContain('33/32');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('tooLong');
    expect(html).toContain('disabled');
  });
  it('omits email when the account has none', () => {
    const html = renderToStaticMarkup(<ProfileNameForm profile={{ ...profile, email: null }} />);
    expect(html).not.toContain('reader@example.test');
    expect(html).not.toContain('>email<');
  });
  it('announces profile loading until the request resolves', () => {
    expect(renderToStaticMarkup(<ProfileNameSettings />)).toContain('role="status"');
  });
});
