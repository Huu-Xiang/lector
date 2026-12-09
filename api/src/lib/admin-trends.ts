import { db } from '../db';
import { sourceReport, type SourceReport } from './source-counts';
import { billingConfig } from './billing';
import { LANGUAGES, type LanguageCode } from './languages';
import { listLibraryBooks } from './library-content';

export const TREND_RANGES = [7, 30, 90] as const;
export type TrendRange = (typeof TREND_RANGES)[number];

export interface TrendDay {
  date: string;
  signups: number;
  active: number;
  lookups: number;
  wordsSaved: number;
  practiced: number;
  minutesRead: number;
  freePhraseTranslations: number;
  freeContextTranslations: number;
  rmbOrders: number;
  rmbFen: number;
}

export interface AdminTrends {
  range: TrendRange;
  from: string;
  to: string;
  excludedAccounts: number;
  daily: TrendDay[];
  funnel: {
    signedUp: number;
    verified: number;
    finishedSetup: number;
    studied: number;
    lookedUp: number;
    savedWord: number;
    finishedOnboarding: number;
    cameBack: number;
    hitLimit: number;
    paid: number;
  };
  retention: {
    nextDay: { eligible: number; returned: number };
    afterWeek: { eligible: number; returned: number };
  };
  rmb: { orders: number; fen: number; refundedOrders: number; refundedFen: number };
  /** Anonymous traffic-source totals for from..to; operator accounts cannot be left out. */
  sources: SourceReport;
  channelGroups: Array<{ group: string; visits: number | null; signups: number }>;
  productBreakdown: Array<{ event: string; feature: string; count: number }>;
  vocabTests: Array<{
    language: string;
    started: number;
    finished: number;
    levelApplied: number;
    bookOpened: number;
  }>;
  coreFeatureUsage: Array<{ event: string; count: number }>;
  growth: {
    inviteCodes: number;
    invitesInRange: number;
    invitesTotal: number;
    inviteGrants: number;
    redeemers: number;
    activeRedeemers: number;
    paidRedeemers: number;
    books: Array<{ title: string; learners: number }>;
    subscriptions: Array<{ plan: string; cycle: string; count: number }>;
    ai: {
      calls: number;
      tokenInput: number;
      tokenOutput: number;
      tokenTotal: number;
      tokenSamples: number;
      activeLearners: number;
    };
  };
}

const CHANNELS: Record<string, string> = Object.fromEntries([
  ...'google bing baidu duckduckgo yandex sogou so360 yahoo naver ecosia brave'
    .split(' ')
    .map((s) => [s, 'SEO']),
  ...'chatgpt perplexity claude gemini copilot deepseek kimi doubao'
    .split(' ')
    .map((s) => [s, 'GEO']),
  ...'xiaohongshu zhihu weibo douban bilibili v2ex appinn sspai juejin wechat reddit x facebook instagram linkedin youtube github hackernews producthunt telegram discord'
    .split(' ')
    .map((s) => [s, 'Social']),
  ['campaign', 'Campaign'],
  ['email', 'Campaign'],
  ['direct', 'Direct'],
  ['other', 'Other'],
]);

export function groupSources(sources: SourceReport['sources']) {
  const groups = ['SEO', 'GEO', 'Social', 'Campaign', 'Direct', 'Other'].map((group) => ({
    group,
    visits: 0,
    signups: 0,
  }));
  for (const source of sources) {
    const row = groups.find((item) => item.group === CHANNELS[source.source]);
    if (!row) throw new Error(`Unknown source: ${source.source}`);
    row.visits += source.visits;
    row.signups += source.signups;
  }
  return groups;
}

const DAY_MS = 86_400_000;

function isoDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function addDays(day: string, n: number): string {
  return isoDay(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS);
}

// Better Auth writes createdAt as an ISO string; older rows can hold epoch milliseconds.
function signupDay(createdAt: string | number | null): string | null {
  if (createdAt === null || createdAt === '') return null;
  const ms = typeof createdAt === 'number' ? createdAt : Number(createdAt);
  const t = Number.isFinite(ms) ? ms : Date.parse(String(createdAt));
  return Number.isNaN(t) ? null : isoDay(t);
}

export function parseTrendRange(raw: string | undefined): TrendRange {
  const n = Number(raw);
  return (TREND_RANGES as readonly number[]).includes(n) ? (n as TrendRange) : 30;
}

/**
 * Service-wide daily totals for the admin dashboard. Signups, AI counters and
 * orders use UTC days; dailyStats rows use each learner's own time zone.
 */
/** AI allowances that end a learner's free help for the day or month. */
const AI_LIMIT_METRICS = [
  'wordGlossesPerMonth',
  'llmRequestsPerMonth',
  'phraseTranslationsPerDay',
  'contextTranslationsPerDay',
] as const;

/** A learner's current allowance for a metric; null means no limit. */
export type LimitOf = (userId: string, metric: (typeof AI_LIMIT_METRICS)[number]) => number | null;

export function buildAdminTrends(
  range: TrendRange,
  now: Date,
  excludeUserIds: ReadonlySet<string>,
  limitOf: LimitOf = () => null,
): AdminTrends {
  const to = isoDay(now.getTime());
  const from = addDays(to, -(range - 1));
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  const byDay = new Map<string, TrendDay>(
    days.map((date) => [
      date,
      {
        date,
        signups: 0,
        active: 0,
        lookups: 0,
        wordsSaved: 0,
        practiced: 0,
        minutesRead: 0,
        freePhraseTranslations: 0,
        freeContextTranslations: 0,
        rmbOrders: 0,
        rmbFen: 0,
      },
    ]),
  );
  const counted = (userId: string) => !excludeUserIds.has(userId);

  const users = (
    db.prepare('SELECT id, emailVerified, createdAt FROM user').all() as {
      id: string;
      emailVerified: number | null;
      createdAt: string | number | null;
    }[]
  ).filter((u) => counted(u.id));
  const knownUsers = new Set(users.map((u) => u.id));

  const activeDays = new Map<string, Set<string>>();
  const studyRows = db
    .prepare(
      `SELECT userId, date,
              SUM(dictionaryLookups) AS lookups, SUM(newWordsSaved) AS saved,
              SUM(clozePracticed) AS practiced, SUM(minutesRead) AS minutes
       FROM dailyStats
       WHERE sessionStartedAt IS NOT NULL
          OR wordsRead + newWordsSaved + wordsMarkedKnown + minutesRead
             + clozePracticed + dictionaryLookups + COALESCE(ankiReviews, 0) > 0
       GROUP BY userId, date`,
    )
    .all() as {
    userId: string;
    date: string;
    lookups: number;
    saved: number;
    practiced: number;
    minutes: number;
  }[];
  const lookedUp = new Set<string>();
  const savedWord = new Set<string>();
  for (const row of studyRows) {
    if (!knownUsers.has(row.userId)) continue;
    if (row.lookups > 0) lookedUp.add(row.userId);
    if (row.saved > 0) savedWord.add(row.userId);
    let set = activeDays.get(row.userId);
    if (!set) {
      set = new Set();
      activeDays.set(row.userId, set);
    }
    set.add(row.date);
    const day = byDay.get(row.date);
    if (!day) continue;
    day.active += 1;
    day.lookups += row.lookups;
    day.wordsSaved += row.saved;
    day.practiced += row.practiced;
    day.minutesRead += row.minutes;
  }

  const hasCounters = Boolean(
    db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='usage_counters'").get(),
  );
  if (hasCounters) {
    const counters = db
      .prepare(
        `SELECT userId, metric, period, value FROM usage_counters
         WHERE metric IN ('phraseTranslationsPerDay', 'contextTranslationsPerDay')
           AND period >= ? AND period <= ?`,
      )
      .all(from, to) as { userId: string; metric: string; period: string; value: number }[];
    for (const row of counters) {
      const day = byDay.get(row.period);
      if (!day || !knownUsers.has(row.userId)) continue;
      if (row.metric === 'phraseTranslationsPerDay') day.freePhraseTranslations += row.value;
      else day.freeContextTranslations += row.value;
    }
  }

  const rmb = { orders: 0, fen: 0, refundedOrders: 0, refundedFen: 0 };
  const orders = db
    .prepare(
      `SELECT userId, status, amountFen, paidAt FROM cn_orders
       WHERE status IN ('SUCCEEDED', 'REFUNDED') AND paidAt IS NOT NULL`,
    )
    .all() as { userId: string; status: string; amountFen: number; paidAt: string }[];
  for (const order of orders) {
    if (!counted(order.userId)) continue;
    const day = byDay.get(order.paidAt.slice(0, 10));
    if (!day) continue;
    if (order.status === 'REFUNDED') {
      rmb.refundedOrders += 1;
      rmb.refundedFen += order.amountFen;
      continue;
    }
    day.rmbOrders += 1;
    day.rmbFen += order.amountFen;
    rmb.orders += 1;
    rmb.fen += order.amountFen;
  }

  const setupDone = new Set(
    (db.prepare('SELECT userId FROM onboarding_progress').all() as { userId: string }[]).map(
      (r) => r.userId,
    ),
  );
  const onboardingDone = new Set(
    (
      db.prepare("SELECT userId FROM onboarding_progress WHERE status = 'completed'").all() as {
        userId: string;
      }[]
    ).map((r) => r.userId),
  );

  for (const row of db.prepare('SELECT DISTINCT userId FROM vocab').all() as {
    userId: string;
  }[]) {
    savedWord.add(row.userId);
  }

  const hitLimit = new Set<string>();
  const usageRows = db
    .prepare(
      `SELECT userId, metric, MAX(value) AS value FROM usage_counters
       WHERE metric IN (${AI_LIMIT_METRICS.map(() => '?').join(', ')})
       GROUP BY userId, metric`,
    )
    .all(...AI_LIMIT_METRICS) as {
    userId: string;
    metric: (typeof AI_LIMIT_METRICS)[number];
    value: number;
  }[];
  for (const row of usageRows) {
    if (!knownUsers.has(row.userId) || hitLimit.has(row.userId)) continue;
    const limit = limitOf(row.userId, row.metric);
    if (limit !== null && limit > 0 && row.value >= limit) hitLimit.add(row.userId);
  }

  const paid = new Set<string>(
    (
      db
        .prepare(
          `SELECT userId FROM cn_orders WHERE status = 'SUCCEEDED'
           UNION SELECT userId FROM billing_subscriptions
           WHERE userId IS NOT NULL AND status IN ('active', 'trialing', 'past_due', 'paused', 'canceled')`,
        )
        .all() as { userId: string }[]
    ).map((r) => r.userId),
  );

  const funnel = {
    signedUp: 0,
    verified: 0,
    finishedSetup: 0,
    studied: 0,
    lookedUp: 0,
    savedWord: 0,
    finishedOnboarding: 0,
    cameBack: 0,
    hitLimit: 0,
    paid: 0,
  };
  const retention = {
    nextDay: { eligible: 0, returned: 0 },
    afterWeek: { eligible: 0, returned: 0 },
  };
  for (const user of users) {
    const joined = signupDay(user.createdAt);
    if (!joined || joined < from || joined > to) continue;
    const day = byDay.get(joined);
    if (day) day.signups += 1;
    const studied = [...(activeDays.get(user.id) ?? [])];
    funnel.signedUp += 1;
    if (user.emailVerified === 1) funnel.verified += 1;
    if (setupDone.has(user.id)) funnel.finishedSetup += 1;
    if (studied.length > 0) funnel.studied += 1;
    if (lookedUp.has(user.id)) funnel.lookedUp += 1;
    if (savedWord.has(user.id)) funnel.savedWord += 1;
    if (onboardingDone.has(user.id)) funnel.finishedOnboarding += 1;
    if (studied.some((d) => d > joined)) funnel.cameBack += 1;
    if (hitLimit.has(user.id)) funnel.hitLimit += 1;
    if (paid.has(user.id)) funnel.paid += 1;

    const nextDay = addDays(joined, 1);
    if (nextDay < to) {
      retention.nextDay.eligible += 1;
      if (studied.includes(nextDay)) retention.nextDay.returned += 1;
    }
    const weekLater = addDays(joined, 7);
    if (weekLater <= to) {
      retention.afterWeek.eligible += 1;
      if (studied.some((d) => d >= weekLater)) retention.afterWeek.returned += 1;
    }
  }

  const sources = sourceReport(from, to);
  const channelGroups: AdminTrends['channelGroups'] = groupSources(sources.sources);
  const invited = db
    .prepare(
      `SELECT inviteeId FROM invites
    WHERE claimedAt >= ? AND claimedAt < ? AND inviteeId IS NOT NULL`,
    )
    .all(`${from}T00:00:00.000Z`, `${addDays(to, 1)}T00:00:00.000Z`) as { inviteeId: string }[];
  channelGroups.splice(4, 0, {
    group: 'Invite',
    visits: null,
    signups: invited.filter((row) => knownUsers.has(row.inviteeId)).length,
  });
  const productBreakdown = db
    .prepare(
      `SELECT event, json_extract(dimensions, '$.feature') AS feature,
      SUM(count) AS count FROM product_daily
    WHERE date >= ? AND date <= ? AND event IN ('quota_hit', 'import_finished', 'content_selected')
      AND json_extract(dimensions, '$.feature') IS NOT NULL
    GROUP BY event, feature ORDER BY event, count DESC, feature`,
    )
    .all(from, to) as AdminTrends['productBreakdown'];
  const quizRows = db
    .prepare(
      `SELECT json_extract(dimensions, '$.language') AS language, event, SUM(count) AS count
    FROM product_daily WHERE date BETWEEN ? AND ? AND event IN ('quiz_started','quiz_finished','quiz_level_applied','quiz_book_opened')
    AND json_extract(dimensions, '$.language') IS NOT NULL GROUP BY language,event`,
    )
    .all(from, to) as Array<{ language: string; event: string; count: number }>;
  const quizByLanguage = new Map<string, AdminTrends['vocabTests'][number]>();
  const quizFields = {
    quiz_started: 'started',
    quiz_finished: 'finished',
    quiz_level_applied: 'levelApplied',
    quiz_book_opened: 'bookOpened',
  } as const;
  for (const row of quizRows) {
    if (!Object.hasOwn(LANGUAGES, row.language) || !Object.hasOwn(quizFields, row.event)) continue;
    const item = quizByLanguage.get(row.language) ?? {
      language: row.language,
      started: 0,
      finished: 0,
      levelApplied: 0,
      bookOpened: 0,
    };
    item[quizFields[row.event as keyof typeof quizFields]] += row.count;
    quizByLanguage.set(row.language, item);
  }
  const vocabTests = [...quizByLanguage.values()].sort(
    (a, b) => b.started - a.started || a.language.localeCompare(b.language),
  );
  const featureEvents = [
    'reading_opened',
    'word_lookup',
    'word_saved',
    'review_completed',
    'audio_started',
    'import_finished',
    'quiz_started',
  ];
  const featureRows = db
    .prepare(
      `SELECT event, SUM(count) AS count FROM product_daily WHERE date BETWEEN ? AND ? AND event IN (${featureEvents.map(() => '?').join(',')}) GROUP BY event`,
    )
    .all(from, to, ...featureEvents) as Array<{ event: string; count: number }>;
  const featureCounts = new Map(featureRows.map((row) => [row.event, row.count]));
  const coreFeatureUsage = featureEvents.map((event) => ({
    event,
    count: featureCounts.get(event) ?? 0,
  }));
  const allInvites = db.prepare('SELECT inviteeId, inviterId, claimedAt FROM invites').all() as {
    inviteeId: string | null;
    inviterId: string;
    claimedAt: string;
  }[];
  const eligibleInvites = allInvites.filter(
    (row) => row.inviteeId && knownUsers.has(row.inviteeId) && counted(row.inviterId),
  );
  const inviteCodes = (
    db.prepare('SELECT userId FROM invite_codes').all() as { userId: string }[]
  ).filter((row) => knownUsers.has(row.userId)).length;
  const inviteGrants = (
    db.prepare("SELECT userId FROM plan_grants WHERE source = 'invite'").all() as {
      userId: string;
    }[]
  ).filter((row) => knownUsers.has(row.userId)).length;
  const redeems = (
    db.prepare('SELECT userId, MIN(at) AS at FROM redeem_uses GROUP BY userId').all() as {
      userId: string;
      at: string;
    }[]
  ).filter((row) => knownUsers.has(row.userId));
  const activeAfter = db.prepare(
    "SELECT 1 FROM product_events WHERE userId = ? AND occurredAt > ? AND event IN ('reading_time','word_lookup','review_answer','practice_answer') LIMIT 1",
  );
  const dailyAfter = db.prepare(
    'SELECT 1 FROM dailyStats WHERE userId = ? AND date > ? AND (minutesRead > 0 OR dictionaryLookups > 0 OR clozePracticed > 0 OR ankiReviews > 0) LIMIT 1',
  );
  const paidAfter = db.prepare(
    "SELECT 1 FROM cn_orders WHERE userId = ? AND status IN ('SUCCEEDED','PAID') AND paidAt > ? UNION ALL SELECT 1 FROM product_events WHERE userId = ? AND event = 'payment_succeeded' AND json_extract(dimensions, '$.feature') = 'paddle' AND occurredAt > ? LIMIT 1",
  );
  const bookNames = new Map<string, string>();
  for (const language of Object.keys(LANGUAGES) as LanguageCode[])
    for (const book of listLibraryBooks(language))
      bookNames.set(`library-${language}-${book.slug}`, book.title);
  const bookUsers = new Map<string, Set<string>>();
  for (const row of db
    .prepare(
      `SELECT id, userId FROM collections
       WHERE substr(COALESCE(lastReadAt, createdAt), 1, 10) >= ?
         AND substr(COALESCE(lastReadAt, createdAt), 1, 10) <= ?`,
    )
    .all(from, to) as {
    id: string;
    userId: string;
  }[]) {
    if (!knownUsers.has(row.userId) || !bookNames.has(row.id)) continue;
    const readers = bookUsers.get(row.id) ?? new Set<string>();
    readers.add(row.userId);
    bookUsers.set(row.id, readers);
  }
  const books = [...bookUsers]
    .map(([id, readers]) => ({ title: bookNames.get(id)!, learners: readers.size }))
    .sort((a, b) => b.learners - a.learners || a.title.localeCompare(b.title))
    .slice(0, 10);
  const subscriptionMap = new Map<string, { plan: string; cycle: string; count: number }>();
  for (const row of db
    .prepare(
      "SELECT userId,priceId FROM billing_subscriptions WHERE status IN ('active','past_due')",
    )
    .all() as { userId: string | null; priceId: string | null }[]) {
    if (!row.userId || !knownUsers.has(row.userId)) continue;
    const price = billingConfig.prices.find((item) => item.id === row.priceId);
    const plan = price?.plan ?? 'unknown';
    const cycle = price?.cycle ?? 'unknown';
    const key = `${plan}:${cycle}`;
    const entry = subscriptionMap.get(key) ?? { plan, cycle, count: 0 };
    entry.count++;
    subscriptionMap.set(key, entry);
  }
  const ai = db
    .prepare(
      "SELECT COALESCE(SUM(count),0) AS calls, COALESCE(SUM(tokenInput),0) AS tokenInput, COALESCE(SUM(tokenOutput),0) AS tokenOutput, COALESCE(SUM(tokenTotal),0) AS tokenTotal, COALESCE(SUM(tokenSamples),0) AS tokenSamples FROM product_daily WHERE event='ai_attempt' AND date BETWEEN ? AND ?",
    )
    .get(from, to) as Omit<AdminTrends['growth']['ai'], 'activeLearners'>;
  const activeLearners = [...activeDays.values()].filter((dates) =>
    [...dates].some((date) => date >= from && date <= to),
  ).length;
  const growth: AdminTrends['growth'] = {
    inviteCodes,
    invitesInRange: eligibleInvites.filter(
      (row) => row.claimedAt.slice(0, 10) >= from && row.claimedAt.slice(0, 10) <= to,
    ).length,
    invitesTotal: eligibleInvites.length,
    inviteGrants,
    redeemers: redeems.length,
    activeRedeemers: redeems.filter(
      (row) =>
        activeAfter.get(row.userId, row.at) ||
        dailyAfter.get(row.userId, addDays(row.at.slice(0, 10), 1)),
    ).length,
    paidRedeemers: redeems.filter((row) => paidAfter.get(row.userId, row.at, row.userId, row.at))
      .length,
    books,
    subscriptions: [...subscriptionMap.values()],
    ai: { ...ai, activeLearners },
  };
  return {
    range,
    from,
    to,
    excludedAccounts: excludeUserIds.size,
    daily: days.map((d) => byDay.get(d)!),
    funnel,
    retention,
    rmb,
    sources,
    channelGroups,
    productBreakdown,
    vocabTests,
    coreFeatureUsage,
    growth,
  };
}
