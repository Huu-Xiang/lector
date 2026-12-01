import { createHash } from 'node:crypto';
import { db } from '../db';
import type { Database } from 'bun:sqlite';

export function anonymousAliasNumber(userId: string): number {
  return (
    1000 + (createHash('sha256').update(`readfox-lb-v1:${userId}`).digest().readUInt32BE(0) % 9000)
  );
}

export function cleanDisplayName(value: string): string {
  return value.replace(/[\x00-\x1f\x7f]/g, '').trim();
}

export function readPublicProfile(userId: string, database: Database = db) {
  const rows = database
    .prepare(
      "SELECT key, value FROM settings WHERE userId = ? AND key IN ('customDisplayName', 'leaderboardVisible', 'targetLanguage')",
    )
    .all(userId) as { key: string; value: string }[];
  const settings: Record<string, unknown> = {};
  for (const row of rows) {
    try {
      settings[row.key] = JSON.parse(row.value);
    } catch {
      /* Invalid legacy settings use defaults. */
    }
  }
  const customDisplayName =
    typeof settings.customDisplayName === 'string'
      ? cleanDisplayName(settings.customDisplayName)
      : '';
  return {
    customDisplayName,
    aliasNumber: anonymousAliasNumber(userId),
    leaderboardVisible: settings.leaderboardVisible !== false,
    targetLanguage:
      typeof settings.targetLanguage === 'string' && settings.targetLanguage
        ? settings.targetLanguage
        : 'en',
  };
}

export function utcWeek(now = new Date()) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 6);
  const reset = new Date(start);
  reset.setUTCDate(reset.getUTCDate() + 7);
  return {
    weekStart: start.toISOString().slice(0, 10),
    weekEnd: end.toISOString().slice(0, 10),
    resetsAt: reset.toISOString(),
  };
}

export function weeklyRanks(userId: string | null, now = new Date(), database: Database = db) {
  const week = utcWeek(now);
  const rows = database
    .prepare(
      `SELECT userId, language, SUM(minutesRead) AS minutesRead, SUM(wordsRead) AS wordsRead FROM dailyStats WHERE date >= ? AND date <= ? GROUP BY userId, language`,
    )
    .all(week.weekStart, week.weekEnd) as {
    userId: string;
    language: string;
    minutesRead: number;
    wordsRead: number;
  }[];
  const totals = new Map<
    string,
    { minutesRead: number; wordsRead: number; language: string; languageMinutes: number }
  >();
  for (const row of rows) {
    const total = totals.get(row.userId) ?? {
      minutesRead: 0,
      wordsRead: 0,
      language: '',
      languageMinutes: 0,
    };
    total.minutesRead += row.minutesRead;
    total.wordsRead += row.wordsRead;
    if (
      row.minutesRead > total.languageMinutes ||
      (row.minutesRead > 0 &&
        row.minutesRead === total.languageMinutes &&
        row.language < total.language)
    ) {
      total.language = row.language;
      total.languageMinutes = row.minutesRead;
    }
    totals.set(row.userId, total);
  }
  if (userId && !totals.has(userId))
    totals.set(userId, { minutesRead: 0, wordsRead: 0, language: '', languageMinutes: 0 });
  const excludedEmails = new Set(
    [process.env.LECTOR_ADMIN_EMAILS, process.env.BILLING_EXEMPT_EMAILS]
      .flatMap((value) => (value ?? '').split(','))
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean),
  );
  const excludedIds = new Set<string>();
  if (
    excludedEmails.size &&
    database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='user'").get()
  ) {
    for (const user of database.prepare('SELECT id, email FROM user').all() as {
      id: string;
      email: string;
    }[]) {
      if (excludedEmails.has(user.email.toLowerCase())) excludedIds.add(user.id);
    }
  }
  const ranked = [...totals]
    .map(([id, total]) => ({ id, ...total, profile: readPublicProfile(id, database) }))
    .filter(
      (entry) =>
        !excludedIds.has(entry.id) &&
        entry.profile.leaderboardVisible &&
        (entry.minutesRead > 0 || entry.id === userId),
    )
    .sort(
      (a, b) =>
        b.minutesRead - a.minutesRead ||
        b.wordsRead - a.wordsRead ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  return { week, ranked };
}

export function weeklyLeaderboard(userId: string, now = new Date()) {
  const { week, ranked } = weeklyRanks(userId, now);
  const visible = readPublicProfile(userId).leaderboardVisible;
  const awardCounts = new Map(
    (
      db
        .prepare('SELECT userId, COUNT(*) AS count FROM leaderboard_weekly_awards GROUP BY userId')
        .all() as { userId: string; count: number }[]
    ).map((row) => [row.userId, row.count]),
  );
  const entries = ranked.map((entry, index) => ({
    rank: index + 1,
    minutesRead: entry.minutesRead,
    language: entry.language || entry.profile.targetLanguage,
    isCurrentUser: entry.id === userId,
    displayName: entry.profile.customDisplayName || null,
    isAnonymous: !entry.profile.customDisplayName,
    aliasNumber: entry.profile.aliasNumber,
    medal:
      index < 3 && entry.minutesRead > 0 ? (['gold', 'silver', 'bronze'] as const)[index] : null,
    awardCount: awardCounts.get(entry.id) ?? 0,
  }));
  const index = entries.findIndex((entry) => entry.isCurrentUser);
  const mine = entries[index];
  const me = mine
    ? {
        ...mine,
        totalParticipants: entries.length,
        topPercent: Math.max(1, Math.ceil((mine.rank / entries.length) * 100)),
        nextRank: index > 0 ? mine.rank - 1 : null,
        minutesToNextRank:
          index > 0 ? Math.max(1, entries[index - 1].minutesRead - mine.minutesRead + 1) : 0,
      }
    : null;
  const start = Math.max(0, Math.min(index - 2, entries.length - 5));
  return {
    ...week,
    visible,
    totalParticipants: entries.length,
    me,
    neighbors: mine ? entries.slice(start, start + 5) : [],
    top: entries.slice(0, 20),
  };
}
