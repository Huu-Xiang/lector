import '../test-guard';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { db } from '../db';
import app from './stats';
import { anonymousAliasNumber, utcWeek, weeklyLeaderboard } from '../lib/leaderboard';

const now = new Date('2026-12-06T23:59:59.999Z');
function reset() {
  db.prepare('DELETE FROM dailyStats').run();
  db.prepare(
    "DELETE FROM settings WHERE key IN ('customDisplayName', 'leaderboardVisible', 'targetLanguage')",
  ).run();
}
function add(user: string, minutes: number, words = 0, date = '2026-12-01', language = 'en') {
  db.prepare(
    'INSERT INTO dailyStats (userId, date, language, minutesRead, wordsRead) VALUES (?, ?, ?, ?, ?)',
  ).run(user, date, language, minutes, words);
}
function setting(user: string, key: string, value: unknown) {
  db.prepare('INSERT INTO settings (userId, key, value) VALUES (?, ?, ?)').run(
    user,
    key,
    JSON.stringify(value),
  );
}

describe('weekly leaderboard', () => {
  beforeEach(reset);
  afterEach(reset);
  test('UTC Monday through Sunday window includes year boundaries', () => {
    expect(utcWeek(now)).toEqual({
      weekStart: '2026-11-30',
      weekEnd: '2026-12-06',
      resetsAt: '2026-12-07T00:00:00.000Z',
    });
    expect(utcWeek(new Date('2026-12-07T00:00:00Z')).weekStart).toBe('2026-12-07');
    expect(utcWeek(new Date('2027-01-01T10:00:00Z')).weekStart).toBe('2026-12-28');
    add('a', 100, 1, '2026-11-29');
    add('a', 10, 1, '2026-11-30');
    add('a', 20, 1, '2026-12-06');
    add('a', 100, 1, '2026-12-07');
    expect(weeklyLeaderboard('a', now).me?.minutesRead).toBe(30);
  });
  test('aggregates languages, ranks deterministically, calculates progress and never leaks identities', () => {
    add('a', 20, 20);
    add('b', 20, 21);
    add('c', 20, 20);
    add('me', 5, 1);
    add('me', 10, 2, '2026-12-02', 'fr');
    setting('b', 'customDisplayName', 'Public Fox');
    const result = weeklyLeaderboard('me', now);
    expect(result.top.map((entry) => entry.aliasNumber)).toEqual(
      ['b', 'a', 'c', 'me'].map(anonymousAliasNumber),
    );
    expect(result.me).toMatchObject({
      rank: 4,
      minutesRead: 15,
      topPercent: 100,
      totalParticipants: 4,
      minutesToNextRank: 6,
      nextRank: 3,
      language: 'fr',
    });
    expect(result.top[0]).toMatchObject({ displayName: 'Public Fox', isAnonymous: false });
    expect(JSON.stringify(result)).not.toContain('userId');
  });
  test('zero-minute current user participates with configured fallback language, opt-out removes all traces', () => {
    setting('local', 'targetLanguage', 'ja');
    expect(weeklyLeaderboard('local', now).me).toMatchObject({
      rank: 1,
      topPercent: 100,
      minutesRead: 0,
      language: 'ja',
      nextRank: null,
      minutesToNextRank: 0,
    });
    add('hidden', 999);
    add('other', 2);
    setting('hidden', 'leaderboardVisible', false);
    setting('local', 'leaderboardVisible', false);
    const result = weeklyLeaderboard('local', now);
    expect(result).toMatchObject({ visible: false, me: null, neighbors: [], totalParticipants: 1 });
    expect(result.top[0].aliasNumber).toBe(anonymousAliasNumber('other'));
  });
  test('rounds percent upward and requires one more minute to pass a minutes tie', () => {
    add('a', 10, 100);
    add('b', 10, 50);
    add('c', 5);
    expect(weeklyLeaderboard('b', now).me).toMatchObject({
      rank: 2,
      totalParticipants: 3,
      topPercent: 67,
      nextRank: 1,
      minutesToNextRank: 1,
    });
    expect(weeklyLeaderboard('a', now).me?.topPercent).toBe(34);
  });
  test('five-row window clamps at both bounds and centers in the middle; top list is capped', () => {
    for (let i = 1; i <= 25; i++) add(`u${i}`, 26 - i);
    for (const [user, first, last] of [
      ['u1', 1, 5],
      ['u13', 11, 15],
      ['u25', 21, 25],
    ] as const) {
      const result = weeklyLeaderboard(user, now);
      expect(result.neighbors.map((entry) => entry.rank)).toEqual(
        Array.from({ length: 5 }, (_, i) => first + i),
      );
      expect(result.neighbors.at(-1)?.rank).toBe(last);
      expect(result.top).toHaveLength(20);
      expect(result.totalParticipants).toBe(25);
    }
  });
  test('route exposes weekly result', async () => {
    const response = await app.request('/leaderboard');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ visible: true, totalParticipants: 1 });
  });
  test('shows current medals and prior award counts without exposing user IDs or codes', () => {
    db.prepare("DELETE FROM leaderboard_weekly_awards WHERE userId = 'medal-reader'").run();
    add('medal-reader', 30);
    db.prepare(
      "INSERT INTO leaderboard_weekly_awards (weekKey,userId,rank,minutes,rewardDays,redeemCode,createdAt) VALUES ('2026-11-23','medal-reader',1,30,6,'SECRET','2026-11-30T00:00:00Z')",
    ).run();
    const result = weeklyLeaderboard('medal-reader', now);
    expect(result.me).toMatchObject({ medal: 'gold', awardCount: 1 });
    expect(JSON.stringify(result)).not.toContain('SECRET');
    expect(JSON.stringify(result)).not.toContain('medal-reader');
    db.prepare("DELETE FROM leaderboard_weekly_awards WHERE userId = 'medal-reader'").run();
  });
  test('excludes configured operator accounts from public rankings', () => {
    db.exec('CREATE TABLE IF NOT EXISTS user (id TEXT PRIMARY KEY, email TEXT NOT NULL)');
    db.prepare(
      "INSERT INTO user (id,email) VALUES ('ranking-operator','ranking-operator@example.test')",
    ).run();
    const previous = process.env.LECTOR_ADMIN_EMAILS;
    process.env.LECTOR_ADMIN_EMAILS = 'ranking-operator@example.test';
    try {
      add('ranking-operator', 100);
      add('reader', 30);
      expect(weeklyLeaderboard('reader', now).me?.rank).toBe(1);
    } finally {
      if (previous === undefined) delete process.env.LECTOR_ADMIN_EMAILS;
      else process.env.LECTOR_ADMIN_EMAILS = previous;
      db.prepare("DELETE FROM user WHERE id = 'ranking-operator'").run();
    }
  });
});
