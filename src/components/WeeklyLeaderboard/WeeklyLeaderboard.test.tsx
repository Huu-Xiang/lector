import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { WeeklyLeaderboard } from '@/lib/leaderboard';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    `${key}${values ? `:${JSON.stringify(values)}` : ''}`,
}));
vi.mock('@/lib/leaderboard', () => ({ getWeeklyLeaderboard: vi.fn(), updateProfile: vi.fn() }));
vi.mock('@/lib/app-navigation', () => ({
  AppLink: ({ children, ...props }: { children: ReactNode; href: string }) => (
    <a {...props}>{children}</a>
  ),
}));
import { LeaderboardContent, WeeklyLeaderboardCard } from './index';

const data: WeeklyLeaderboard = {
  weekStart: '2026-11-30',
  weekEnd: '2026-12-06',
  resetsAt: '2026-12-07T00:00:00.000Z',
  visible: true,
  totalParticipants: 3,
  me: {
    rank: 2,
    totalParticipants: 3,
    topPercent: 67,
    nextRank: 1,
    minutesToNextRank: 11,
    minutesRead: 10,
    language: 'en',
    displayName: null,
    isAnonymous: true,
    aliasNumber: 1234,
  },
  neighbors: [
    {
      rank: 1,
      minutesRead: 20,
      language: 'fr',
      displayName: 'Fox <script>',
      isAnonymous: false,
      aliasNumber: 9999,
      isCurrentUser: false,
    },
    {
      rank: 2,
      minutesRead: 10,
      language: 'en',
      displayName: null,
      isAnonymous: true,
      aliasNumber: 1234,
      isCurrentUser: true,
    },
  ],
  top: [],
};

describe('WeeklyLeaderboard', () => {
  it('keeps the native rank summary visible while the neighbor list is collapsed', () => {
    const html = renderToStaticMarkup(
      <LeaderboardContent data={data} compact onVisibilityChange={vi.fn()} />,
    );
    expect(html).toContain('leaderboard-rank');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('topPercent:{&quot;percent&quot;:67}');
    expect(html).toContain('nextRank:{&quot;minutes&quot;:11,&quot;rank&quot;:1}');
    expect(html).not.toContain('<ol');
    expect(html).not.toContain('Fox &lt;script&gt;');
  });

  it('shows localized aliases and sage-highlighted current user in the web spotlight', () => {
    const html = renderToStaticMarkup(
      <LeaderboardContent data={data} onVisibilityChange={vi.fn()} />,
    );
    expect(html).toContain('anonymousAlias:{&quot;number&quot;:1234}');
    expect(html).toContain('aria-current="true"');
    expect(html).toContain('var(--primary-soft)');
    expect(html).toContain('Fox &lt;script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('top20');
    expect(html).toContain('href="/settings#profile-name"');
    expect(html).toContain('FR');
  });

  it('replaces ranking and lists with a re-enable control after opting out', () => {
    const html = renderToStaticMarkup(
      <LeaderboardContent
        data={{ ...data, visible: false, me: null, neighbors: [] }}
        compact
        busy
        error="saveFailed"
        onVisibilityChange={vi.fn()}
      />,
    );
    expect(html).toContain('weekly-leaderboard-hidden');
    expect(html).toContain('reenable');
    expect(html).toContain('disabled');
    expect(html).toContain('role="alert"');
    expect(html).not.toContain('leaderboard-rank');
    expect(html).not.toContain('<ol');
  });

  it('renders a loading status before data arrives', () => {
    const html = renderToStaticMarkup(<WeeklyLeaderboardCard />);
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('role="status"');
    expect(html).toContain('loading');
  });

  it('does not promise a next rank to the first-place reader', () => {
    const html = renderToStaticMarkup(
      <LeaderboardContent
        data={{ ...data, me: { ...data.me!, rank: 1, nextRank: null, minutesToNextRank: 0 } }}
        onVisibilityChange={vi.fn()}
      />,
    );
    expect(html).not.toContain('nextRank:');
  });
});

it.each([false, true])('shows an unranked reading prompt in compact=%s', (compact) => {
  const html = renderToStaticMarkup(
    <LeaderboardContent
      data={{ ...data, me: null, neighbors: [], top: data.neighbors }}
      compact={compact}
      onVisibilityChange={vi.fn()}
    />,
  );
  expect(html).toContain('leaderboard-unranked');
  expect(html).toContain('unrankedHint');
  expect(html).toContain('href="/"');
  expect(html).toContain('goToLibrary');
  expect(html).not.toContain('leaderboard-rank');
  if (!compact) {
    expect(html).toContain('aria-label="leaders"');
    expect(html).toContain('Fox &lt;script&gt;');
    expect(html).not.toContain('spotlight');
    expect(html).not.toContain('top20');
    expect(html).not.toContain('neighbors');
  }
});

it('shows a reset prompt instead of an empty list for an empty board', () => {
  const html = renderToStaticMarkup(
    <LeaderboardContent
      data={{ ...data, me: null, neighbors: [], top: [], totalParticipants: 0 }}
      onVisibilityChange={vi.fn()}
    />,
  );
  expect(html).toContain('leaderboard-unranked');
  expect(html).toContain('leaderboard-empty');
  expect(html).not.toContain('<ol');
  expect(html).not.toContain('top20');
});

it('falls back to top readers when a ranked reader has no neighbors', () => {
  const html = renderToStaticMarkup(
    <LeaderboardContent
      data={{ ...data, neighbors: [], top: data.neighbors }}
      onVisibilityChange={vi.fn()}
    />,
  );
  expect(html).toContain('leaderboard-rank');
  expect(html).toContain('aria-label="leaders"');
  expect(html).toContain('Fox &lt;script&gt;');
  expect(html).not.toContain('top20');
});
