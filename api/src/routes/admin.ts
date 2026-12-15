/**
 * Admin dashboard API (#221) — operator-only visibility + support actions.
 * Mounted at /api/admin behind `requireAdmin` (index.ts), so every handler
 * here can assume the caller is an admin in cloud proper.
 *
 * Visibility: user list + detail (signup, plan, status, last-active, library
 * size, storage, month usage, languages) + aggregate summary (including
 * language totals and recency).
 * Support actions (each audit-logged): export, suspend/restore, comp/uncomp
 * (Cloud/Plus billing bypass), reset MFA, trigger password reset, resend /
 * force email verification, revoke sessions.
 * Deferred (own issues): impersonate (#320), hard-delete/GDPR (#321),
 * $-cost dashboard (#226).
 */
import { activeGrantMap, endGrants } from '../lib/plan-grants';
import { decideRefund, listRefundRequests, requestOwner } from '../lib/cn-refund';
import { Hono, type Context } from 'hono';
import { db } from '../db';
import {
  makeRequireAdmin,
  setSuspended,
  suspendedMap,
  setCompedPlan,
  compedPlanMap,
  isAdmin,
  adminConfig,
  type AdminGateOptions,
  type CompPlan,
} from '../lib/admin';
import {
  applyPaddleEvent,
  billingConfig,
  findBillingSubscriptions,
  findPaddleCustomerId,
  getUserEmail,
} from '../lib/billing';
import { recordAdminAction, recentAuditLog, type AdminAction } from '../lib/admin-audit';
import {
  campaignCodes,
  createCampaign,
  listCampaigns,
  normalizeCode,
  setCampaignActive,
} from '../lib/redeem';
import { maskEmail } from '../lib/mask-email';
import { aiTimingReport, parseTimingDays, timingRangeEnds } from '../lib/ai-timing';
import { buildAdminTrends, parseTrendRange } from '../lib/admin-trends';
import { bodyLimit } from 'hono/body-limit';
import { productAnalyticsReport } from '../lib/product-analytics';
import { importProductSearchReport } from '../lib/product-search-report';
import { productEmailsSetting, setProductEmails } from '../lib/app-settings';
import { entitlements } from '../lib/entitlements';
import { getAuthEngine, isTrustedProductOrigin } from '../lib/accounts';
import {
  isValidLanguageCode,
  LANGUAGES,
  normalizeEnabledLanguages,
  type LanguageCode,
} from '../lib/languages';
import {
  makePaddleBillingOperations,
  PaddleBillingError,
  type PaddleBillingReader,
} from '../lib/paddle-billing';

export interface AdminUserLanguage {
  code: string;
  name: string;
  flag: string;
  target: boolean;
  enabled: boolean;
  lessons: number;
  vocab: number;
  knownWords: number;
  wordsRead: number;
}

export interface AdminLanguageStat {
  code: string;
  name: string;
  flag: string;
  optedIn: number;
  contentUsers: number;
  targetUsers: number;
  lessons: number;
  vocab: number;
  knownWords: number;
  wordsRead: number;
}

/**
 * Auth-engine actions the support endpoints trigger. A seam so route tests
 * inject stubs instead of driving Better Auth's real email flow; prod binds
 * to the engine (built only in cloud, where these routes run).
 */
export interface AdminAuthActions {
  requestPasswordReset: (email: string) => Promise<void>;
  sendVerificationEmail: (email: string) => Promise<void>;
}

export interface AdminRouteOptions {
  freeTierEnabled?: boolean;
  billingExemptEmails?: Set<string>;
  billingResyncEnabled?: boolean;
  billingReader?: PaddleBillingReader;
  now?: () => Date;
}

const PADDLE_RESYNC_COOLDOWN_MS = 30_000;

const realAuthActions: AdminAuthActions = {
  requestPasswordReset: async (email) => {
    await getAuthEngine().api.requestPasswordReset({ body: { email } });
  },
  sendVerificationEmail: async (email) => {
    await getAuthEngine().api.sendVerificationEmail({ body: { email } });
  },
};

// The plan a priceId maps to, from billing config. An entitled subscription
// whose price we can't map is still a paying account; label it 'cloud' (the base plan).
function priceToPlan(priceId: string | null): 'cloud' | 'plus' | 'max' | null {
  if (!priceId) return null;
  return billingConfig.prices.find((p) => p.id === priceId)?.plan ?? null;
}

const ENTITLED = new Set(['active', 'trialing', 'past_due']);
const STATUS_RANK = ['active', 'trialing', 'past_due', 'paused', 'canceled'];

interface AuthUserRow {
  id: string;
  email: string;
  name: string | null;
  emailVerified: number | null;
  createdAt: string | null;
}

interface SubRow {
  userId: string | null;
  paddleCustomerId: string;
  status: string;
  priceId: string | null;
  currentPeriodEnd: string | null;
  occurredAt: string;
}

/** Best subscription for an account (by tenant id or by customer email), or null. */
function resolveSub(
  user: AuthUserRow,
  subsByUser: Map<string, SubRow[]>,
  subsByCustomer: Map<string, SubRow[]>,
  customerIdsByEmail: Map<string, string[]>,
): SubRow | null {
  const candidates: SubRow[] = [...(subsByUser.get(user.id) ?? [])];
  for (const cid of customerIdsByEmail.get(user.email.toLowerCase()) ?? []) {
    candidates.push(...(subsByCustomer.get(cid) ?? []));
  }
  let best: SubRow | null = null;
  for (const s of candidates) {
    if (!best) {
      best = s;
      continue;
    }
    const r = STATUS_RANK.indexOf(s.status);
    const br = STATUS_RANK.indexOf(best.status);
    if (r !== -1 && (br === -1 || r < br || (r === br && s.occurredAt > best.occurredAt))) best = s;
  }
  return best;
}

/** Does the usage_counters table exist? It's created by the entitlements
 * engine (#222); this dashboard degrades gracefully to zero usage when that
 * has not been deployed yet, in either merge order. */
function hasUsageCounters(): boolean {
  // bun:sqlite .get() returns null (not undefined) for no rows — test
  // truthiness, not `!== undefined`, or an absent table reads as present.
  return Boolean(
    db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='usage_counters'").get(),
  );
}

/** Usage per user for a metric+window, keyed by userId (empty if #222 absent). */
function usageForPeriod(metric: string, period: string): Map<string, number> {
  if (!hasUsageCounters()) return new Map();
  const rows = db
    .prepare('SELECT userId, value FROM usage_counters WHERE metric = ? AND period = ?')
    .all(metric, period) as { userId: string; value: number }[];
  return new Map(rows.map((r) => [r.userId, r.value]));
}

function currentPeriods(now: () => Date): { month: string; day: string } {
  const iso = now().toISOString();
  return { month: iso.slice(0, 7), day: iso.slice(0, 10) };
}

function countBy(table: string): Map<string, number> {
  const rows = db.prepare(`SELECT userId, COUNT(*) AS n FROM ${table} GROUP BY userId`).all() as {
    userId: string;
    n: number;
  }[];
  return new Map(rows.map((r) => [r.userId, r.n]));
}

function pushInto<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function languageMeta(code: string): { code: string; name: string; flag: string } {
  if (isValidLanguageCode(code)) {
    const lang = LANGUAGES[code];
    return { code, name: lang.name, flag: lang.flag };
  }
  return { code, name: code, flag: '' };
}

/** Raw setting strings keyed by userId. */
function rawSettingsByUser(key: string): Map<string, string> {
  const rows = db.prepare('SELECT userId, value FROM settings WHERE key = ?').all(key) as {
    userId: string;
    value: string;
  }[];
  return new Map(rows.map((row) => [row.userId, row.value]));
}

/** JSON-encoded (`"af"`) or raw (`af`) — see active-language.ts. */
function parseSettingLanguage(value: string | undefined): LanguageCode | null {
  if (!value) return null;
  const raw = value.replace(/^"|"$/g, '');
  return isValidLanguageCode(raw) ? raw : null;
}

function parseEnabledLanguages(value: string | undefined): LanguageCode[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? normalizeEnabledLanguages(parsed) : [];
  } catch {
    return [];
  }
}

/** Counts keyed userId → language → n. */
function countByUserLanguage(table: string): Map<string, Map<string, number>> {
  const rows = db
    .prepare(`SELECT userId, language, COUNT(*) AS n FROM ${table} GROUP BY userId, language`)
    .all() as { userId: string; language: string; n: number }[];
  return foldUserLanguageCounts(rows);
}

function wordsReadByUserLanguage(): Map<string, Map<string, number>> {
  const rows = db
    .prepare(
      `SELECT userId, language, COALESCE(SUM(wordsRead), 0) AS n FROM dailyStats
       GROUP BY userId, language`,
    )
    .all() as { userId: string; language: string; n: number }[];
  return foldUserLanguageCounts(rows);
}

function totalsFrom(byLang: Map<string, Map<string, number>>): Map<string, number> {
  const out = new Map<string, number>();
  for (const [userId, langs] of byLang) {
    let n = 0;
    for (const count of langs.values()) n += count;
    out.set(userId, n);
  }
  return out;
}

function foldUserLanguageCounts(
  rows: { userId: string; language: string; n: number }[],
): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const row of rows) {
    let inner = out.get(row.userId);
    if (!inner) {
      inner = new Map();
      out.set(row.userId, inner);
    }
    inner.set(row.language, row.n);
  }
  return out;
}

function assembleUserLanguages(
  target: LanguageCode | null,
  enabled: readonly LanguageCode[],
  lessons: Map<string, number> | undefined,
  vocab: Map<string, number> | undefined,
  knownWords: Map<string, number> | undefined,
  wordsRead: Map<string, number> | undefined,
): AdminUserLanguage[] {
  const enabledSet = new Set<string>(enabled);
  const codes = new Set<string>();
  if (target) codes.add(target);
  for (const code of enabled) codes.add(code);
  for (const bucket of [lessons, vocab, knownWords, wordsRead]) {
    if (!bucket) continue;
    for (const code of bucket.keys()) codes.add(code);
  }

  const rows = [...codes].map((code) => {
    return {
      ...languageMeta(code),
      target: code === target,
      enabled: enabledSet.has(code) || code === target,
      lessons: lessons?.get(code) ?? 0,
      vocab: vocab?.get(code) ?? 0,
      knownWords: knownWords?.get(code) ?? 0,
      wordsRead: wordsRead?.get(code) ?? 0,
    };
  });
  rows.sort((a, b) => {
    if (a.target !== b.target) return a.target ? -1 : 1;
    return b.lessons - a.lessons || a.name.localeCompare(b.name);
  });
  return rows;
}

function rollupLanguages(users: Array<{ languages: AdminUserLanguage[] }>): AdminLanguageStat[] {
  const byCode = new Map<string, AdminLanguageStat>();
  for (const user of users) {
    for (const lang of user.languages) {
      let stat = byCode.get(lang.code);
      if (!stat) {
        stat = {
          code: lang.code,
          name: lang.name,
          flag: lang.flag,
          optedIn: 0,
          contentUsers: 0,
          targetUsers: 0,
          lessons: 0,
          vocab: 0,
          knownWords: 0,
          wordsRead: 0,
        };
        byCode.set(lang.code, stat);
      }
      if (lang.enabled) stat.optedIn += 1;
      if (lang.lessons + lang.vocab + lang.wordsRead > 0) stat.contentUsers += 1;
      if (lang.target) stat.targetUsers += 1;
      stat.lessons += lang.lessons;
      stat.vocab += lang.vocab;
      stat.knownWords += lang.knownWords;
      stat.wordsRead += lang.wordsRead;
    }
  }
  return [...byCode.values()].sort(
    (a, b) =>
      b.contentUsers - a.contentUsers ||
      b.optedIn - a.optedIn ||
      b.lessons - a.lessons ||
      a.name.localeCompare(b.name),
  );
}

const DAY_MS = 86_400_000;

// lastActiveAt is a session updatedAt (full ISO) or a dailyStats.date
// (YYYY-MM-DD, UTC midnight). The date-only branch can be up to a day stale.
function isActiveSince(iso: string | null, cutoffMs: number): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  return !Number.isNaN(t) && t >= cutoffMs;
}

function onboardingCounts(): { completed: number; inProgress: number; skipped: number } {
  const rows = db
    .prepare(
      `SELECT o.status, COUNT(*) AS n
       FROM onboarding_progress o
       INNER JOIN user u ON u.id = o.userId
       GROUP BY o.status`,
    )
    .all() as { status: string; n: number }[];
  const counts = { completed: 0, inProgress: 0, skipped: 0 };
  for (const row of rows) {
    if (row.status === 'completed') counts.completed = row.n;
    else if (row.status === 'in_progress') counts.inProgress = row.n;
    else if (row.status === 'skipped') counts.skipped = row.n;
  }
  return counts;
}

function readingSourceBreakdown() {
  const classify = (id: string, cover: string) => `CASE
    WHEN ${id} LIKE 'library-%' THEN 'public'
    WHEN ${id} LIKE 'feed-%' OR ${id} LIKE 'article-%' OR ${cover} LIKE 'https://%' THEN 'feed'
    ELSE 'personal' END`;
  const sources = db
    .prepare(
      `
    WITH shelf AS (
      SELECT c.userId, c.id AS bookId, ${classify('c.id', 'c.coverUrl')} AS source
      FROM collections c JOIN user u ON u.id = c.userId
      UNION ALL
      SELECT l.userId, l.id AS bookId, ${classify('l.id', 'NULL')} AS source
      FROM lessons l JOIN user u ON u.id = l.userId WHERE l.collectionId IS NULL
    ), active AS (
      SELECT DISTINCT l.userId, ${classify('COALESCE(l.collectionId, l.id)', 'c.coverUrl')} AS source
      FROM lessons l JOIN user u ON u.id = l.userId
      LEFT JOIN collections c ON c.id = l.collectionId AND c.userId = l.userId
      WHERE COALESCE(l.progress_percentComplete, 0) > 0 OR COALESCE(l.progress_scrollPosition, 0) > 0
    )
    SELECT 'shelf' AS kind, userId, source, COUNT(*) AS books FROM shelf GROUP BY userId, source
    UNION ALL
    SELECT 'active' AS kind, userId, source, 0 AS books FROM active
  `,
    )
    .all() as { kind: string; userId: string; source: string; books: number }[];
  function count(kind: string) {
    const users = new Map<string, Set<string>>();
    const books = { publicBooks: 0, personalBooks: 0, feedBooks: 0 };
    for (const row of sources.filter((row) => row.kind === kind)) {
      const flags = users.get(row.userId) ?? new Set<string>();
      flags.add(row.source);
      users.set(row.userId, flags);
      if (row.source === 'public') books.publicBooks += row.books;
      else if (row.source === 'personal') books.personalBooks += row.books;
      else books.feedBooks += row.books;
    }
    const counts = {
      totalUsers: users.size,
      publicOnly: 0,
      personalOnly: 0,
      both: 0,
      feedOnly: 0,
      publicUsers: 0,
      personalUsers: 0,
      feedUsers: 0,
    };
    for (const flags of users.values()) {
      const pub = flags.has('public');
      const own = flags.has('personal');
      if (pub) counts.publicUsers++;
      if (own) counts.personalUsers++;
      if (flags.has('feed')) counts.feedUsers++;
      if (pub && own) counts.both++;
      else if (pub) counts.publicOnly++;
      else if (own) counts.personalOnly++;
      else counts.feedOnly++;
    }
    return { counts, books };
  }
  const shelf = count('shelf');
  return {
    libraryHolders: { ...shelf.counts, ...shelf.books },
    activeReaders: count('active').counts,
  };
}

export function makeAdminRoutes(
  gate: AdminGateOptions = adminConfig,
  authActions: AdminAuthActions = realAuthActions,
  options: AdminRouteOptions = {},
) {
  const app = new Hono();
  const resolveEmail = gate.resolveEmail ?? getUserEmail;
  const freeTierEnabled = options.freeTierEnabled ?? billingConfig.freeTierEnabled;
  const billingExemptEmails = options.billingExemptEmails ?? billingConfig.exemptEmails;
  const billingResyncEnabled =
    options.billingResyncEnabled ?? (billingConfig.enforced && Boolean(billingConfig.apiKey));
  const billingReader = options.billingReader ?? makePaddleBillingOperations(billingConfig);
  const now = options.now ?? (() => new Date());
  const lastPaddleResync = new Map<string, number>();
  const paddleResyncInFlight = new Set<string>();

  app.use('*', makeRequireAdmin(gate));

  // Write an audit entry for a mutating action, resolving the actor's email.
  function audit(
    c: Context,
    action: AdminAction,
    targetUserId: string,
    targetEmail: string | null,
    detail?: string | null,
  ): void {
    const actorUserId = c.get('userId') as string;
    recordAdminAction({
      actorUserId,
      actorEmail: resolveEmail(actorUserId),
      action,
      targetUserId,
      targetEmail,
      detail,
    });
  }

  // A user's email (for audit + guards), or null if the id is unknown.
  function targetEmail(id: string): string | null {
    const row = db.prepare('SELECT email FROM user WHERE id = ?').get(id) as
      | { email: string }
      | undefined;
    return row?.email ?? null;
  }

  app.post('/annotations/:id/hide', (c) => {
    const id = c.req.param('id');
    const annotation = db
      .prepare('SELECT userId FROM reader_annotations WHERE id = ? AND isPublic = 1')
      .get(id) as { userId: string } | undefined;
    if (!annotation) return c.json({ error: 'Annotation not found' }, 404);
    db.transaction(() => {
      db.prepare('UPDATE reader_annotations SET hidden = 1 WHERE id = ?').run(id);
      audit(c, 'hide_annotation', annotation.userId, null, id);
    })();
    return c.json({ ok: true });
  });

  // Shared assembly: every account with its plan/status/usage/library facts.
  function buildUserRows(periods = currentPeriods(now)) {
    const users = db
      .prepare('SELECT id, email, name, emailVerified, createdAt FROM user')
      .all() as AuthUserRow[];

    const subs = db
      .prepare(
        'SELECT userId, paddleCustomerId, status, priceId, currentPeriodEnd, occurredAt FROM billing_subscriptions',
      )
      .all() as SubRow[];
    const subsByUser = new Map<string, SubRow[]>();
    const subsByCustomer = new Map<string, SubRow[]>();
    for (const s of subs) {
      if (s.userId) pushInto(subsByUser, s.userId, s);
      pushInto(subsByCustomer, s.paddleCustomerId, s);
    }
    const customers = db.prepare('SELECT paddleCustomerId, email FROM billing_customers').all() as {
      paddleCustomerId: string;
      email: string;
    }[];
    const customerIdsByEmail = new Map<string, string[]>();
    for (const cust of customers) {
      pushInto(customerIdsByEmail, cust.email.toLowerCase(), cust.paddleCustomerId);
    }

    const collections = countBy('collections');
    const lessonsByLang = countByUserLanguage('lessons');
    const vocabByLang = countByUserLanguage('vocab');
    const knownWordsByLang = countByUserLanguage('knownWords');
    const lessons = totalsFrom(lessonsByLang);
    const vocab = totalsFrom(vocabByLang);
    const knownWords = totalsFrom(knownWordsByLang);
    const wordsReadByLang = wordsReadByUserLanguage();
    const targetByUser = rawSettingsByUser('targetLanguage');
    const enabledByUser = rawSettingsByUser('enabledLanguages');

    // Storage proxy: bytes of stored lesson text per user (the dominant
    // user-owned payload; dictionaries/banks are shared, not counted).
    const storage = new Map<string, number>(
      (
        db
          .prepare(
            'SELECT userId, COALESCE(SUM(LENGTH(textContent)), 0) AS bytes FROM lessons GROUP BY userId',
          )
          .all() as { userId: string; bytes: number }[]
      ).map((r) => [r.userId, r.bytes]),
    );

    // Last active: most recent Better Auth session touch, else latest daily
    // stat day. Sessions are the truer "seen recently" signal.
    const lastSession = new Map<string, string>(
      (
        db.prepare('SELECT userId, MAX(updatedAt) AS t FROM session GROUP BY userId').all() as {
          userId: string;
          t: string | null;
        }[]
      )
        .filter((r) => r.t)
        .map((r) => [r.userId, r.t as string]),
    );
    const lastStat = new Map<string, string>(
      (
        db.prepare('SELECT userId, MAX(date) AS d FROM dailyStats GROUP BY userId').all() as {
          userId: string;
          d: string | null;
        }[]
      )
        .filter((r) => r.d)
        .map((r) => [r.userId, r.d as string]),
    );

    const llm = usageForPeriod('llmRequestsPerMonth', periods.month);
    const tts = usageForPeriod('ttsCharsPerMonth', periods.month);
    const journalWords = usageForPeriod('journalWordsPerMonth', periods.month);
    const wordGlosses = usageForPeriod('wordGlossesPerMonth', periods.month);
    const phraseTranslations = usageForPeriod('phraseTranslationsPerDay', periods.day);
    const contextTranslations = usageForPeriod('contextTranslationsPerDay', periods.day);
    const suspended = suspendedMap();
    const comped = compedPlanMap();
    const grants = activeGrantMap();

    return users.map((u) => {
      const sub = resolveSub(u, subsByUser, subsByCustomer, customerIdsByEmail);
      const entitled = sub !== null && ENTITLED.has(sub.status);
      const compedPlan = comped.get(u.id) ?? null;
      // Env-exempt accounts resolve to `unlimited` in the entitlement engine,
      // so they are neither paid subscribers nor Free cost centres here.
      const billingExempt = billingExemptEmails.has(u.email.toLowerCase());
      const plan = entitled
        ? (priceToPlan(sub!.priceId) ?? 'cloud')
        : freeTierEnabled && compedPlan === null && !billingExempt
          ? 'free'
          : null;
      return {
        id: u.id,
        email: u.email,
        name: u.name,
        emailVerified: u.emailVerified === 1,
        createdAt: u.createdAt,
        plan,
        status: sub?.status ?? 'none',
        entitled,
        compedPlan,
        grant: grants.get(u.id) ?? null,
        currentPeriodEnd: sub?.currentPeriodEnd ?? null,
        suspended: suspended.has(u.id),
        suspendedReason: suspended.get(u.id) ?? null,
        lastActiveAt: lastSession.get(u.id) ?? lastStat.get(u.id) ?? null,
        library: {
          collections: collections.get(u.id) ?? 0,
          lessons: lessons.get(u.id) ?? 0,
          vocab: vocab.get(u.id) ?? 0,
          knownWords: knownWords.get(u.id) ?? 0,
          storageBytes: storage.get(u.id) ?? 0,
        },
        languages: assembleUserLanguages(
          parseSettingLanguage(targetByUser.get(u.id)),
          parseEnabledLanguages(enabledByUser.get(u.id)),
          lessonsByLang.get(u.id),
          vocabByLang.get(u.id),
          knownWordsByLang.get(u.id),
          wordsReadByLang.get(u.id),
        ),
        usage: {
          period: periods.month,
          dayPeriod: periods.day,
          llmRequests: llm.get(u.id) ?? 0,
          ttsChars: tts.get(u.id) ?? 0,
          journalWords: journalWords.get(u.id) ?? 0,
          wordGlossesPerMonth: wordGlosses.get(u.id) ?? 0,
          phraseTranslationsPerDay: phraseTranslations.get(u.id) ?? 0,
          contextTranslationsPerDay: contextTranslations.get(u.id) ?? 0,
          tracked: hasUsageCounters(),
        },
      };
    });
  }

  // GET /api/admin/access — cheap yes/no the client nav probes to decide
  // whether to render the Admin link. Reachable by any authed account (it's
  // behind requireAdmin, so a non-admin already got 403 before here) — 200
  // means "you are an admin".
  app.get('/access', (c) => c.json({ admin: true }));

  // GET /api/admin/summary — service-wide aggregates.
  app.get('/summary', (c) => {
    const periods = currentPeriods(now);
    const rows = buildUserRows(periods);
    const byPlan: Record<string, number> = {};
    const byStatus: Record<string, number> = {};
    let subscribers = 0;
    let freeAccounts = 0;
    let verified = 0;
    let suspended = 0;
    const usageTotals = {
      llmRequests: 0,
      ttsChars: 0,
      journalWords: 0,
      wordGlossesPerMonth: 0,
      phraseTranslationsPerDay: 0,
      contextTranslationsPerDay: 0,
    };
    const freeUsageTotals = {
      wordGlossesPerMonth: 0,
      phraseTranslationsPerDay: 0,
      contextTranslationsPerDay: 0,
    };
    for (const r of rows) {
      byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
      if (r.entitled) {
        subscribers++;
        byPlan[r.plan ?? 'cloud'] = (byPlan[r.plan ?? 'cloud'] ?? 0) + 1;
      }
      if (r.plan === 'free') {
        freeAccounts++;
        freeUsageTotals.wordGlossesPerMonth += r.usage.wordGlossesPerMonth;
        freeUsageTotals.phraseTranslationsPerDay += r.usage.phraseTranslationsPerDay;
        freeUsageTotals.contextTranslationsPerDay += r.usage.contextTranslationsPerDay;
      }
      if (r.emailVerified) verified++;
      if (r.suspended) suspended++;
      usageTotals.llmRequests += r.usage.llmRequests;
      usageTotals.ttsChars += r.usage.ttsChars;
      usageTotals.journalWords += r.usage.journalWords;
      usageTotals.wordGlossesPerMonth += r.usage.wordGlossesPerMonth;
      usageTotals.phraseTranslationsPerDay += r.usage.phraseTranslationsPerDay;
      usageTotals.contextTranslationsPerDay += r.usage.contextTranslationsPerDay;
    }
    const nowMs = now().getTime();
    return c.json({
      users: rows.length,
      verified,
      subscribers,
      freeAccounts,
      suspended,
      byPlan,
      byStatus,
      period: periods.month,
      dayPeriod: periods.day,
      usageTotals,
      freeUsageTotals,
      usageTracked: hasUsageCounters(),
      billingResyncAvailable: billingResyncEnabled,
      languages: rollupLanguages(rows),
      activeLast7Days: rows.filter((r) => isActiveSince(r.lastActiveAt, nowMs - 7 * DAY_MS)).length,
      activeLast30Days: rows.filter((r) => isActiveSince(r.lastActiveAt, nowMs - 30 * DAY_MS))
        .length,
      withLibrary: rows.filter((r) => r.library.lessons > 0).length,
      onboarding: onboardingCounts(),
      readingSources: readingSourceBreakdown(),
    });
  });

  // GET /api/admin/trends?days=7|30|90 — daily service totals, without
  // operator and billing-exempt accounts.
  app.get('/trends', (c) => {
    const users = db.prepare('SELECT id, email FROM user').all() as { id: string; email: string }[];
    const excluded = new Set(
      users
        .filter((u) => {
          const email = u.email.toLowerCase();
          return gate.emails.has(email) || billingExemptEmails.has(email);
        })
        .map((u) => u.id),
    );
    return c.json(
      buildAdminTrends(
        parseTrendRange(c.req.query('days')),
        now(),
        excluded,
        (userId, metric) => entitlements.resolveEntitlements(userId).limits[metric] ?? null,
      ),
    );
  });

  app.get('/product-analytics', (c) => {
    const requested = Number(c.req.query('days'));
    const days = [7, 30, 90, 180, 365, 731].includes(requested) ? requested : 30;
    return c.json(productAnalyticsReport(days, now()));
  });

  app.post(
    '/product-analytics/search',
    bodyLimit({ maxSize: 512_000, onError: (c) => c.json({ error: 'too_large' }, 413) }),
    async (c) => {
      if (!isTrustedProductOrigin(c.req.header('origin'))) return c.body(null, 403);
      if (c.req.header('content-type')?.split(';')[0] !== 'application/json')
        return c.body(null, 415);
      const input: unknown = await c.req.json().catch(() => null);
      const imported = importProductSearchReport(input, now());
      if (imported === null) return c.json({ error: 'invalid_search_report' }, 400);
      return c.json({ imported });
    },
  );

  // GET/PUT /api/admin/email-switch — the one switch for every lifecycle mail.
  // GET /api/admin/ai-timing?days=1|7|30|90 — anonymous AI latency and cache hit counts.
  app.get('/ai-timing', (c) => {
    const days = parseTimingDays(c.req.query('days'));
    const { from, to } = timingRangeEnds(days, now());
    return c.json(aiTimingReport(from, to));
  });

  app.get('/email-switch', (c) => c.json(productEmailsSetting()));

  app.put('/email-switch', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { enabled?: unknown } | null;
    if (typeof body?.enabled !== 'boolean')
      return c.json({ error: 'enabled must be a boolean' }, 400);
    setProductEmails(body.enabled);
    audit(c, 'product_emails', 'service', null, body.enabled ? 'on' : 'off');
    return c.json(productEmailsSetting());
  });

  // The dashboard never lists a real address or a name. An operator who needs the
  // address asks for it per account, and that request is written to the audit log.
  function publicRow(row: ReturnType<typeof buildUserRows>[number]) {
    return { ...row, email: maskEmail(row.email), name: null };
  }

  // GET /api/admin/users — every account, with the email masked and no name.
  app.get('/users', (c) => c.json({ users: buildUserRows().map(publicRow) }));

  // GET /api/admin/users/find?email=<full address> — the account id for an exact
  // address. A partial address matches nothing, so the list cannot be mined.
  app.get('/users/find', (c) => {
    const email = (c.req.query('email') ?? '').trim().toLowerCase();
    if (!email) return c.json({ id: null });
    const row = db.prepare('SELECT id FROM user WHERE lower(email) = ?').get(email) as
      | { id: string }
      | undefined;
    return c.json({ id: row?.id ?? null });
  });

  // GET /api/admin/users/:id — one account (same shape as a list row).
  app.get('/users/:id', (c) => {
    const row = buildUserRows().find((r) => r.id === c.req.param('id'));
    if (!row) return c.json({ error: 'User not found' }, 404);
    return c.json(publicRow(row));
  });

  // POST /api/admin/users/:id/reveal-email — the full address, once, and logged.
  app.post('/users/:id/reveal-email', (c) => {
    const id = c.req.param('id');
    const email = targetEmail(id);
    if (email === null) return c.json({ error: 'User not found' }, 404);
    audit(c, 'reveal_email', id, email);
    return c.json({ email });
  });

  // POST /api/admin/users/:id/suspend { reason? } — lock an abuser. Guarded
  // against self-suspension (an admin can't lock themselves out).
  app.post('/users/:id/suspend', async (c) => {
    const id = c.req.param('id');
    const email = targetEmail(id);
    if (email === null) return c.json({ error: 'User not found' }, 404);

    const caller = c.get('userId');
    if (id === caller) return c.json({ error: 'You cannot suspend your own account' }, 400);
    // Also refuse to suspend another admin — operators don't lock each other out.
    if (isAdmin(id, gate)) {
      return c.json({ error: 'Cannot suspend an admin account' }, 400);
    }

    let reason: string | null = null;
    try {
      const body = (await c.req.json()) as { reason?: unknown };
      if (typeof body.reason === 'string' && body.reason.trim()) reason = body.reason.trim();
    } catch {
      /* no body is fine */
    }
    setSuspended(id, true, reason);
    audit(c, 'suspend', id, email, reason);
    return c.json({ id, suspended: true, reason });
  });

  // POST /api/admin/users/:id/restore — lift a suspension.
  app.post('/users/:id/restore', (c) => {
    const id = c.req.param('id');
    const email = targetEmail(id);
    if (email === null) return c.json({ error: 'User not found' }, 404);
    setSuspended(id, false, null);
    audit(c, 'restore', id, email);
    return c.json({ id, suspended: false });
  });

  // POST /api/admin/users/:id/comp { plan: 'cloud'|'plus'|'max', reason? } — grant a
  // complimentary membership at a tier: the account bypasses the Paddle
  // subscription gate (#224) like a BILLING_EXEMPT_EMAILS address, but set here
  // for a specific tester without an env change/redeploy, and tagged with the
  // tier it's comped to. Once the entitlements engine (#222) lands, the comped
  // tier drives that account's limits/models. Enforcement of the gate bypass
  // is the billing middleware reading this flag.
  app.post('/users/:id/comp', async (c) => {
    const id = c.req.param('id');
    const email = targetEmail(id);
    if (email === null) return c.json({ error: 'User not found' }, 404);

    let plan: CompPlan = 'cloud';
    let reason: string | null = null;
    try {
      const body = (await c.req.json()) as { plan?: unknown; reason?: unknown };
      if (body.plan !== 'cloud' && body.plan !== 'plus' && body.plan !== 'max') {
        return c.json({ error: "plan must be 'cloud', 'plus' or 'max'" }, 400);
      }
      plan = body.plan;
      if (typeof body.reason === 'string' && body.reason.trim()) reason = body.reason.trim();
    } catch {
      return c.json({ error: "plan must be 'cloud', 'plus' or 'max'" }, 400);
    }
    setCompedPlan(id, plan, reason);
    audit(c, 'comp', id, email, reason ? `${plan}: ${reason}` : plan);
    return c.json({ id, compedPlan: plan, reason });
  });

  // POST /api/admin/users/:id/end-grants — end the paid plan an RMB order or a redeem
  // code gave this account. Xiaodou sends no refund notice, so the owner calls this
  // after refunding in the Xiaodou portal.
  app.post('/users/:id/end-grants', (c) => {
    const id = c.req.param('id');
    const email = targetEmail(id);
    if (email === null) return c.json({ error: 'User not found' }, 404);
    const ended = endGrants(id);
    audit(c, 'end_grants', id, email, `${ended} grant(s)`);
    return c.json({ id, ended });
  });

  // GET /api/admin/refund-requests — RMB refund requests, pending first.
  app.get('/refund-requests', (c) => c.json({ requests: listRefundRequests() }));

  // POST /api/admin/refund-requests/:id/approve|reject — after refunding in the Xiaodou portal.
  for (const verb of ['approve', 'reject'] as const) {
    app.post(`/refund-requests/:id/${verb}`, (c) => {
      const id = c.req.param('id');
      const owner = requestOwner(id);
      if (!owner || !decideRefund(id, verb === 'approve')) {
        return c.json({ error: 'No pending request with that id' }, 404);
      }
      audit(
        c,
        verb === 'approve' ? 'refund_approve' : 'refund_reject',
        owner.userId,
        owner.email,
        id,
      );
      return c.json({ id, status: verb === 'approve' ? 'APPROVED' : 'REJECTED' });
    });
  }

  // POST /api/admin/users/:id/uncomp — revoke the complimentary membership.
  // The account is billed normally again (locked to /subscribe if it has no
  // entitled subscription).
  app.post('/users/:id/uncomp', (c) => {
    const id = c.req.param('id');
    const email = targetEmail(id);
    if (email === null) return c.json({ error: 'User not found' }, 404);
    setCompedPlan(id, null, null);
    audit(c, 'uncomp', id, email);
    return c.json({ id, compedPlan: null });
  });

  // POST /api/admin/users/:id/resync-paddle — repair a stale local billing
  // mirror from Paddle's current customer + subscription entities. The client
  // supplies no Paddle identifiers: known ids come from the signed mirror and
  // missing customers are discovered by the target account's exact email.
  app.post('/users/:id/resync-paddle', async (c) => {
    if (!billingResyncEnabled) {
      return c.json({ error: 'Paddle billing is not enabled on this deployment' }, 404);
    }
    const id = c.req.param('id');
    const email = targetEmail(id);
    if (email === null) return c.json({ error: 'User not found' }, 404);

    if (paddleResyncInFlight.has(id)) {
      c.header('Retry-After', '1');
      return c.json({ error: 'paddle_resync_rate_limited' }, 429);
    }
    const requestedAt = now().getTime();
    const previous = lastPaddleResync.get(id);
    if (previous !== undefined && requestedAt - previous < PADDLE_RESYNC_COOLDOWN_MS) {
      c.header(
        'Retry-After',
        String(Math.ceil((PADDLE_RESYNC_COOLDOWN_MS - requestedAt + previous) / 1000)),
      );
      return c.json({ error: 'paddle_resync_rate_limited' }, 429);
    }
    // Set before awaiting to make concurrent double-clicks a single outbound
    // sweep. Failed attempts clear the cooldown so an operator can retry.
    lastPaddleResync.set(id, requestedAt);
    paddleResyncInFlight.add(id);

    try {
      const knownCustomerIds = new Set(
        findBillingSubscriptions(id, email).map((subscription) => subscription.paddleCustomerId),
      );
      const emailCustomerId = findPaddleCustomerId(email);
      if (emailCustomerId) knownCustomerIds.add(emailCustomerId);
      const snapshot = await billingReader.fetchBillingSnapshot({
        email,
        knownCustomerIds: [...knownCustomerIds],
      });
      if (snapshot.customers.length === 0 && snapshot.subscriptions.length === 0) {
        lastPaddleResync.delete(id);
        return c.json({ error: 'billing_account_not_found' }, 409);
      }

      const result = db.transaction(() => {
        let applied = 0;
        let stale = 0;
        for (const event of [...snapshot.customers, ...snapshot.subscriptions]) {
          const outcome = applyPaddleEvent(event);
          if (outcome === 'customer' || outcome === 'subscription') applied++;
          else if (outcome === 'stale') stale++;
        }
        const counts = {
          customers: snapshot.customers.length,
          subscriptions: snapshot.subscriptions.length,
          applied,
          stale,
        };
        audit(
          c,
          'paddle_resync',
          id,
          email,
          `${counts.customers} customer(s), ${counts.subscriptions} subscription(s), ${applied} applied, ${stale} current`,
        );
        return counts;
      })();
      return c.json(result);
    } catch (error) {
      lastPaddleResync.delete(id);
      const code = error instanceof PaddleBillingError ? error.code : 'unknown';
      console.error(`[admin] Paddle resync failed: ${code}`);
      return c.json({ error: 'paddle_resync_unavailable' }, 502);
    } finally {
      paddleResyncInFlight.delete(id);
    }
  });

  // POST /api/admin/users/:id/reset-mfa — clear the account's two-factor auth
  // (#310) so a user who lost their authenticator can sign in and re-enrol.
  // Drops the enrolled flag + the stored secret/backup codes.
  app.post('/users/:id/reset-mfa', (c) => {
    const id = c.req.param('id');
    const email = targetEmail(id);
    if (email === null) return c.json({ error: 'User not found' }, 404);
    db.prepare('UPDATE user SET twoFactorEnabled = 0 WHERE id = ?').run(id);
    db.prepare('DELETE FROM twoFactor WHERE userId = ?').run(id);
    audit(c, 'reset_mfa', id, email);
    return c.json({ id, mfaReset: true });
  });

  // POST /api/admin/users/:id/password-reset — send the account a password-reset
  // email (the same flow the user's own "forgot password" triggers).
  app.post('/users/:id/password-reset', async (c) => {
    const id = c.req.param('id');
    const email = targetEmail(id);
    if (email === null) return c.json({ error: 'User not found' }, 404);
    await authActions.requestPasswordReset(email);
    audit(c, 'password_reset', id, email);
    return c.json({ id, passwordResetSent: true });
  });

  // POST /api/admin/users/:id/resend-verification — re-send the verification
  // email to an account that hasn't confirmed its address yet.
  app.post('/users/:id/resend-verification', async (c) => {
    const id = c.req.param('id');
    const row = db.prepare('SELECT email, emailVerified FROM user WHERE id = ?').get(id) as
      | { email: string; emailVerified: number }
      | undefined;
    if (!row) return c.json({ error: 'User not found' }, 404);
    if (row.emailVerified === 1) return c.json({ error: 'Email already verified' }, 400);
    await authActions.sendVerificationEmail(row.email);
    audit(c, 'resend_verification', id, row.email);
    return c.json({ id, verificationSent: true });
  });

  // POST /api/admin/users/:id/verify — force-mark an account's email verified
  // (operator override when a user can't receive the email at all).
  app.post('/users/:id/verify', (c) => {
    const id = c.req.param('id');
    const email = targetEmail(id);
    if (email === null) return c.json({ error: 'User not found' }, 404);
    db.prepare('UPDATE user SET emailVerified = 1 WHERE id = ?').run(id);
    audit(c, 'force_verify', id, email);
    return c.json({ id, emailVerified: true });
  });

  // POST /api/admin/users/:id/revoke-sessions — sign the account out
  // everywhere (compromised/shared account). Deletes all its sessions.
  app.post('/users/:id/revoke-sessions', (c) => {
    const id = c.req.param('id');
    const email = targetEmail(id);
    if (email === null) return c.json({ error: 'User not found' }, 404);
    const revoked = db.prepare('DELETE FROM session WHERE userId = ?').run(id).changes;
    db.prepare('DELETE FROM api_tokens WHERE userId = ?').run(id);
    audit(c, 'revoke_sessions', id, email, `${revoked} session(s)`);
    return c.json({ id, revoked });
  });

  // GET /api/admin/audit — the operator action trail, newest first.
  app.get('/audit', (c) =>
    c.json({
      entries: recentAuditLog(100).map((entry) => ({
        ...entry,
        targetEmail: entry.targetEmail ? maskEmail(entry.targetEmail) : null,
      })),
    }),
  );

  // Redeem-code campaigns (Readfox). A campaign is either one shared code
  // word or a batch of single-use codes; see lib/redeem.ts for the rules.
  app.get('/redeem/campaigns', (c) => c.json({ campaigns: listCampaigns() }));

  app.post('/redeem/campaigns', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const plan = body.plan;
    const days = Number(body.days);
    const perUserLimit = Number(body.perUserLimit ?? 1);
    const totalLimit =
      body.totalLimit === null || body.totalLimit === undefined || body.totalLimit === ''
        ? null
        : Number(body.totalLimit);
    const expiresAt =
      typeof body.expiresAt === 'string' && body.expiresAt ? new Date(body.expiresAt) : null;
    const mode = body.mode;
    if (!name || name.length > 100) return c.json({ error: 'name is required' }, 400);
    if (plan !== 'cloud' && plan !== 'plus' && plan !== 'max') {
      return c.json({ error: "plan must be 'cloud', 'plus' or 'max'" }, 400);
    }
    if (!Number.isInteger(days) || days < 1 || days > 3660) {
      return c.json({ error: 'days must be 1–3660' }, 400);
    }
    if (!Number.isInteger(perUserLimit) || perUserLimit < 1) {
      return c.json({ error: 'perUserLimit must be at least 1' }, 400);
    }
    if (totalLimit !== null && (!Number.isInteger(totalLimit) || totalLimit < 1)) {
      return c.json({ error: 'totalLimit must be empty or at least 1' }, 400);
    }
    if (expiresAt && Number.isNaN(expiresAt.getTime())) {
      return c.json({ error: 'expiresAt is not a date' }, 400);
    }
    let codes: Parameters<typeof createCampaign>[0]['codes'];
    if (mode === 'shared') {
      const code = typeof body.code === 'string' ? normalizeCode(body.code) : '';
      if (!/^[A-Z0-9]{8,32}$/.test(code)) {
        return c.json({ error: 'code must be 8–32 letters or digits' }, 400);
      }
      // A shared code word spreads beyond the people it was given to.
      if (totalLimit === null) {
        return c.json({ error: 'a shared code needs a total use limit' }, 400);
      }
      if (db.prepare('SELECT 1 FROM redeem_codes WHERE code = ?').get(code)) {
        return c.json({ error: 'that code already exists' }, 409);
      }
      codes = { mode: 'shared', code };
    } else if (mode === 'batch') {
      const count = Number(body.count);
      if (!Number.isInteger(count) || count < 1 || count > 1000) {
        return c.json({ error: 'count must be 1–1000' }, 400);
      }
      const prefix = typeof body.prefix === 'string' ? normalizeCode(body.prefix) : '';
      if (prefix && !/^[A-Z0-9]{1,8}$/.test(prefix)) {
        return c.json({ error: 'prefix must be up to 8 letters or digits' }, 400);
      }
      codes = { mode: 'batch', count, prefix };
    } else {
      return c.json({ error: "mode must be 'shared' or 'batch'" }, 400);
    }
    const created = createCampaign({
      name,
      plan,
      days,
      perUserLimit,
      totalLimit,
      expiresAt: expiresAt ? expiresAt.toISOString() : null,
      codes,
    });
    audit(c, 'redeem_campaign', created.campaign.id, null, `${name}: ${plan} ${days}d`);
    return c.json(created, 201);
  });

  app.get('/redeem/campaigns/:id/codes', (c) =>
    c.json({ codes: campaignCodes(c.req.param('id')) }),
  );

  app.post('/redeem/campaigns/:id/active', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { active?: unknown };
    if (typeof body.active !== 'boolean')
      return c.json({ error: 'active must be true/false' }, 400);
    if (!setCampaignActive(c.req.param('id'), body.active)) {
      return c.json({ error: 'Campaign not found' }, 404);
    }
    return c.json({ id: c.req.param('id'), active: body.active });
  });

  return app;
}

export default makeAdminRoutes();
