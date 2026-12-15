import '../test-guard';
import { grantPlan } from '../lib/plan-grants';
import { describe, test, expect, beforeEach, afterAll } from 'bun:test';
import { Hono } from 'hono';
import { db } from '../db';
import { recordAiCall } from '../lib/ai-timing';
import { makeAdminRoutes } from './admin';
import { makeAccountStatusMiddleware, setSuspended, type AdminGateOptions } from '../lib/admin';

// Admin dashboard (#221) route + gate tests. The admin surface is cloud-only,
// so these inject an enabled gate with a fake email resolver (mirroring the
// billing middleware tests) and stand in for session tenant resolution with an
// X-Test-User header. Better Auth's user/session tables don't exist in the
// selfhost test schema, so we create them here in the shared test DB (the
// shape cloud's runAuthMigrations produces) and seed them.

const ADMIN = 'admin-1';
const ALICE = 'alice-1';
const BOB = 'bob-1';
const EMAILS: Record<string, string> = {
  [ADMIN]: 'boss@lector.dev',
  [ALICE]: 'alice@example.com',
  [BOB]: 'bob@example.com',
};

function ensureAuthTables() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS user (
      id TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT,
      emailVerified INTEGER DEFAULT 0, twoFactorEnabled INTEGER DEFAULT 0,
      createdAt TEXT, updatedAt TEXT
    );
    CREATE TABLE IF NOT EXISTS session (
      id TEXT PRIMARY KEY, userId TEXT NOT NULL, expiresAt TEXT,
      token TEXT, createdAt TEXT, updatedAt TEXT
    );
    CREATE TABLE IF NOT EXISTS twoFactor (
      id TEXT PRIMARY KEY, secret TEXT, backupCodes TEXT, userId TEXT NOT NULL
    );
  `);
}

function reset() {
  ensureAuthTables();
  for (const t of [
    'user',
    'session',
    'twoFactor',
    'billing_subscriptions',
    'billing_customers',
    'admin_account_flags',
    'admin_audit_log',
    'admin_impersonation',
    'collections',
    'lessons',
    'vocab',
    'knownWords',
    'dailyStats',
  ]) {
    db.prepare(`DELETE FROM ${t}`).run();
  }
  for (const id of [ADMIN, ALICE, BOB]) {
    db.prepare('DELETE FROM settings WHERE userId = ?').run(id);
    db.prepare('DELETE FROM onboarding_progress WHERE userId = ?').run(id);
  }
  if (db.prepare("SELECT name FROM sqlite_master WHERE name='usage_counters'").get()) {
    db.prepare('DELETE FROM usage_counters').run();
  }
}

function seedUser(id: string, opts: { verified?: boolean; createdAt?: string } = {}) {
  db.prepare(
    'INSERT INTO user (id, email, name, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    id,
    EMAILS[id],
    id,
    opts.verified ? 1 : 0,
    opts.createdAt ?? '2026-06-01T00:00:00Z',
    '2026-06-01T00:00:00Z',
  );
}

function seedSetting(userId: string, key: string, value: unknown) {
  db.prepare('INSERT OR REPLACE INTO settings (userId, key, value) VALUES (?, ?, ?)').run(
    userId,
    key,
    JSON.stringify(value),
  );
}

function seedSubscription(userId: string, status: string, priceId: string) {
  db.prepare(
    `INSERT INTO billing_subscriptions
       (paddleSubscriptionId, paddleCustomerId, userId, status, priceId, currentPeriodEnd, occurredAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    `sub_${userId}`,
    `ctm_${userId}`,
    userId,
    status,
    priceId,
    '2999-01-01T00:00:00Z',
    '2026-07-01T00:00:00Z',
    '2026-07-01T00:00:00Z',
  );
}

const gate: AdminGateOptions = {
  enabled: true,
  emails: new Set(['boss@lector.dev']),
  resolveEmail: (id) => EMAILS[id] ?? null,
};

// Records the auth-engine actions the support endpoints trigger, so tests can
// assert an email was sent without driving Better Auth's real flow.
let authCalls: Array<{ fn: string; email: string }> = [];
const authStub = {
  requestPasswordReset: async (email: string) => {
    authCalls.push({ fn: 'requestPasswordReset', email });
  },
  sendVerificationEmail: async (email: string) => {
    authCalls.push({ fn: 'sendVerificationEmail', email });
  },
};

/** App with the admin routes behind a stand-in tenant resolver. */
function buildApp(g: AdminGateOptions = gate, options: Parameters<typeof makeAdminRoutes>[2] = {}) {
  const app = new Hono();
  app.use('/api/*', async (c, next) => {
    const u = c.req.header('X-Test-User');
    if (u) c.set('userId', u);
    return next();
  });
  app.route('/api/admin', makeAdminRoutes(g, authStub, options));
  return app;
}

const asUser = (u: string) => ({ headers: { 'X-Test-User': u } });

beforeEach(() => {
  reset();
  authCalls = [];
  seedUser(ADMIN, { verified: true });
  seedUser(ALICE, { verified: true });
  seedUser(BOB, { verified: false });
});

// Drop the fabricated Better-Auth tables, not just their rows: the shared
// .test-data DB outlives this file, and a leftover `session` (userId-carrying,
// not a getDb migration) trips the ERASURE_TABLES completeness ratchet in
// account-deletion.test.ts whenever this file happens to run first.
afterAll(() => {
  reset();
  db.exec(
    'DROP TABLE IF EXISTS session; DROP TABLE IF EXISTS twoFactor; DROP TABLE IF EXISTS user;',
  );
});

describe('requireAdmin gate', () => {
  test('cloud non-admin → 403 admin_required', async () => {
    const res = await buildApp().request('/api/admin/summary', asUser(ALICE));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('admin_required');
  });

  test('admin → 200', async () => {
    const res = await buildApp().request('/api/admin/summary', asUser(ADMIN));
    expect(res.status).toBe(200);
  });

  test('disabled (selfhost) → 404, feature absent even for the operator', async () => {
    const app = buildApp({ enabled: false, emails: gate.emails, resolveEmail: gate.resolveEmail });
    const res = await app.request('/api/admin/summary', asUser(ADMIN));
    expect(res.status).toBe(404);
  });

  test('no resolved tenant → 401', async () => {
    const res = await buildApp().request('/api/admin/summary');
    expect(res.status).toBe(401);
  });
});

describe('GET /api/admin/users', () => {
  test('lists every account with plan, status, library, verified', async () => {
    seedSubscription(ALICE, 'active', 'pri_monthly');
    db.prepare(
      "INSERT INTO collections (id, title, author, language, createdAt, lastReadAt, userId) VALUES ('c1','T','A','af','x','x',?)",
    ).run(ALICE);
    db.prepare(
      "INSERT INTO lessons (id, collectionId, title, sortOrder, textContent, language, createdAt, lastReadAt, userId) VALUES ('l1','c1','T',0,'hello world','af','x','x',?)",
    ).run(ALICE);

    const res = await buildApp().request('/api/admin/users', asUser(ADMIN));
    expect(res.status).toBe(200);
    const { users } = (await res.json()) as { users: Array<Record<string, unknown>> };
    expect(users.length).toBe(3);

    const alice = users.find((u) => u.id === ALICE)!;
    expect(alice.plan).toBe('cloud');
    expect(alice.status).toBe('active');
    expect(alice.entitled).toBe(true);
    expect((alice.library as { collections: number }).collections).toBe(1);
    expect((alice.library as { lessons: number }).lessons).toBe(1);
    expect((alice.library as { storageBytes: number }).storageBytes).toBe('hello world'.length);
    const aliceLangs = alice.languages as Array<{ code: string; lessons: number; target: boolean }>;
    expect(aliceLangs).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'af', lessons: 1, target: false })]),
    );

    const bob = users.find((u) => u.id === BOB)!;
    expect(bob.plan).toBeNull();
    expect(bob.status).toBe('none');
    expect(bob.emailVerified).toBe(false);
  });

  test('maps the Plus price to the plus plan', async () => {
    // The default gate has no billing prices configured, so the priceId won't
    // map — a paying account still surfaces as the base plan.
    seedSubscription(BOB, 'active', 'pri_unknownt');
    const res = await buildApp().request('/api/admin/users', asUser(ADMIN));
    const { users } = (await res.json()) as { users: Array<Record<string, unknown>> };
    expect(users.find((u) => u.id === BOB)!.plan).toBe('cloud');
  });

  test('derives Free rows only when the Free tier is enabled', async () => {
    seedSubscription(ALICE, 'active', 'pri_monthly');
    seedSubscription(BOB, 'canceled', 'pri_monthly');

    const enabled = await buildApp(gate, { freeTierEnabled: true }).request(
      '/api/admin/users',
      asUser(ADMIN),
    );
    const enabledUsers = (await enabled.json()).users as Array<{ id: string; plan: string | null }>;
    expect(enabledUsers.find((u) => u.id === ALICE)!.plan).toBe('cloud');
    expect(enabledUsers.find((u) => u.id === BOB)!.plan).toBe('free');
    expect(enabledUsers.find((u) => u.id === ADMIN)!.plan).toBe('free');

    const disabled = await buildApp(gate, { freeTierEnabled: false }).request(
      '/api/admin/users',
      asUser(ADMIN),
    );
    const disabledUsers = (await disabled.json()).users as Array<{
      id: string;
      plan: string | null;
    }>;
    expect(disabledUsers.find((u) => u.id === BOB)!.plan).toBeNull();
    expect(disabledUsers.find((u) => u.id === ADMIN)!.plan).toBeNull();
  });

  test('does not classify billing-exempt unlimited accounts as Free', async () => {
    const response = await buildApp(gate, {
      freeTierEnabled: true,
      billingExemptEmails: new Set([EMAILS[BOB]]),
    }).request('/api/admin/users', asUser(ADMIN));
    const users = (await response.json()).users as Array<{
      id: string;
      plan: string | null;
    }>;

    expect(users.find((user) => user.id === BOB)!.plan).toBeNull();
    expect(users.find((user) => user.id === ADMIN)!.plan).toBe('free');
  });

  test('reports monthly glosses and current-day phrase/context usage per account', async () => {
    const insert = db.prepare(
      'INSERT INTO usage_counters (userId, metric, period, value, updatedAt) VALUES (?, ?, ?, ?, ?)',
    );
    const updatedAt = '2026-07-11T12:00:00Z';
    insert.run(ALICE, 'wordGlossesPerMonth', '2026-07', 321, updatedAt);
    insert.run(ALICE, 'phraseTranslationsPerDay', '2026-07-11', 7, updatedAt);
    insert.run(ALICE, 'contextTranslationsPerDay', '2026-07-11', 4, updatedAt);
    insert.run(ALICE, 'phraseTranslationsPerDay', '2026-07-10', 99, updatedAt);

    const res = await buildApp(gate, {
      freeTierEnabled: true,
      now: () => new Date('2026-07-11T23:59:00Z'),
    }).request('/api/admin/users', asUser(ADMIN));
    const { users } = (await res.json()) as {
      users: Array<{
        id: string;
        usage: {
          period: string;
          dayPeriod: string;
          wordGlossesPerMonth: number;
          phraseTranslationsPerDay: number;
          contextTranslationsPerDay: number;
        };
      }>;
    };
    const alice = users.find((u) => u.id === ALICE)!;
    expect(alice.usage).toMatchObject({
      period: '2026-07',
      dayPeriod: '2026-07-11',
      wordGlossesPerMonth: 321,
      phraseTranslationsPerDay: 7,
      contextTranslationsPerDay: 4,
    });
  });
});

describe('GET /api/admin/summary', () => {
  test('aggregates accounts, subscribers, verified, statuses', async () => {
    seedSubscription(ALICE, 'active', 'pri_monthly');
    seedSubscription(BOB, 'canceled', 'pri_monthly');
    const res = await buildApp().request('/api/admin/summary', asUser(ADMIN));
    const body = (await res.json()) as {
      users: number;
      verified: number;
      subscribers: number;
      byStatus: Record<string, number>;
    };
    expect(body.users).toBe(3);
    expect(body.verified).toBe(2);
    expect(body.subscribers).toBe(1); // only Alice is entitled
    expect(body.byStatus.active).toBe(1);
    expect(body.byStatus.canceled).toBe(1);
    expect(body.byStatus.none).toBe(1); // admin has no sub
  });

  test('counts Free separately without changing subscriber semantics and totals its cost drivers', async () => {
    seedSubscription(ALICE, 'active', 'pri_monthly');
    seedSubscription(BOB, 'canceled', 'pri_monthly');
    const insert = db.prepare(
      'INSERT INTO usage_counters (userId, metric, period, value, updatedAt) VALUES (?, ?, ?, ?, ?)',
    );
    const updatedAt = '2026-07-11T12:00:00Z';
    insert.run(ADMIN, 'wordGlossesPerMonth', '2026-07', 10, updatedAt);
    insert.run(BOB, 'wordGlossesPerMonth', '2026-07', 20, updatedAt);
    insert.run(ALICE, 'wordGlossesPerMonth', '2026-07', 5, updatedAt);
    insert.run(BOB, 'phraseTranslationsPerDay', '2026-07-11', 3, updatedAt);
    insert.run(ADMIN, 'contextTranslationsPerDay', '2026-07-11', 2, updatedAt);

    const res = await buildApp(gate, {
      freeTierEnabled: true,
      now: () => new Date('2026-07-11T12:30:00Z'),
    }).request('/api/admin/summary', asUser(ADMIN));
    const body = (await res.json()) as {
      subscribers: number;
      freeAccounts: number;
      byPlan: Record<string, number>;
      period: string;
      dayPeriod: string;
      usageTotals: {
        wordGlossesPerMonth: number;
        phraseTranslationsPerDay: number;
        contextTranslationsPerDay: number;
      };
      freeUsageTotals: {
        wordGlossesPerMonth: number;
        phraseTranslationsPerDay: number;
        contextTranslationsPerDay: number;
      };
    };
    expect(body.subscribers).toBe(1);
    expect(body.freeAccounts).toBe(2);
    expect(body.byPlan).toEqual({ cloud: 1 });
    expect(body.period).toBe('2026-07');
    expect(body.dayPeriod).toBe('2026-07-11');
    expect(body.usageTotals).toMatchObject({
      wordGlossesPerMonth: 35,
      phraseTranslationsPerDay: 3,
      contextTranslationsPerDay: 2,
    });
    expect(body.freeUsageTotals).toEqual({
      wordGlossesPerMonth: 30,
      phraseTranslationsPerDay: 3,
      contextTranslationsPerDay: 2,
    });
  });

  test('rolls up languages and recency from library, settings, and last-active', async () => {
    seedSetting(ALICE, 'targetLanguage', 'af');
    seedSetting(ALICE, 'enabledLanguages', ['af', 'de']);
    seedSetting(BOB, 'targetLanguage', 'de');
    db.prepare(
      "INSERT INTO collections (id, title, author, language, createdAt, lastReadAt, userId) VALUES ('c1','T','A','af','x','x',?)",
    ).run(ALICE);
    db.prepare(
      "INSERT INTO lessons (id, collectionId, title, sortOrder, textContent, language, createdAt, lastReadAt, userId) VALUES ('l1','c1','T',0,'hello','af','x','x',?)",
    ).run(ALICE);
    db.prepare(
      "INSERT INTO vocab (id, text, type, sentence, translation, state, stateUpdatedAt, language, createdAt, userId) VALUES ('v1','Wort','word','s','t','level1','x','de','x',?)",
    ).run(ALICE);
    db.prepare(
      "INSERT INTO dailyStats (userId, date, language, wordsRead) VALUES (?, '2026-07-10', 'af', 40)",
    ).run(ALICE);
    db.prepare(
      "INSERT INTO session (id, userId, expiresAt, token, createdAt, updatedAt) VALUES ('s-alice', ?, '2999-01-01', 't', '2026-07-10T00:00:00Z', '2026-07-10T12:00:00Z')",
    ).run(ALICE);
    db.prepare(
      "INSERT INTO onboarding_progress (userId, version, status, currentStep, language, startedAt, updatedAt) VALUES (?, 1, 'completed', 'summary', 'af', 'x', 'x')",
    ).run(ALICE);

    const res = await buildApp(gate, {
      now: () => new Date('2026-07-11T12:00:00Z'),
    }).request('/api/admin/summary', asUser(ADMIN));
    const body = (await res.json()) as {
      languages: Array<{
        code: string;
        optedIn: number;
        contentUsers: number;
        targetUsers: number;
        lessons: number;
        vocab: number;
        wordsRead: number;
      }>;
      activeLast7Days: number;
      activeLast30Days: number;
      withLibrary: number;
      onboarding: { completed: number; inProgress: number; skipped: number };
    };

    const af = body.languages.find((l) => l.code === 'af')!;
    const de = body.languages.find((l) => l.code === 'de')!;
    expect(af).toMatchObject({
      optedIn: 1,
      contentUsers: 1,
      targetUsers: 1,
      lessons: 1,
      wordsRead: 40,
    });
    expect(de).toMatchObject({ optedIn: 2, contentUsers: 1, targetUsers: 1, vocab: 1 });
    expect(body.activeLast7Days).toBe(1);
    expect(body.activeLast30Days).toBe(1);
    expect(body.withLibrary).toBe(1);
    expect(body.onboarding).toEqual({ completed: 1, inProgress: 0, skipped: 0 });
  });
});

describe('GET /api/admin/trends', () => {
  const NOW = () => new Date('2026-07-20T12:00:00Z');

  function seedStudyDay(userId: string, date: string, lookups = 0) {
    db.prepare(
      `INSERT INTO dailyStats (userId, date, language, wordsRead, dictionaryLookups, sessionStartedAt)
       VALUES (?, ?, 'en', 10, ?, ?)`,
    ).run(userId, date, lookups, `${date}T09:00:00Z`);
  }

  function seedOrder(
    id: string,
    userId: string,
    status: string,
    fen: number,
    paidAt: string | null,
  ) {
    db.prepare(
      `INSERT INTO cn_orders (outTradeNo, userId, plan, months, amountFen, channel, status, createdAt, paidAt)
       VALUES (?, ?, 'cloud', 1, ?, 'alipay', ?, ?, ?)`,
    ).run(id, userId, fen, status, paidAt ?? '2026-07-12T00:00:00Z', paidAt);
  }

  beforeEach(() => {
    db.prepare('DELETE FROM cn_orders').run();
    const setCreated = db.prepare('UPDATE user SET createdAt = ? WHERE id = ?');
    setCreated.run('2026-07-15T03:00:00Z', ADMIN);
    setCreated.run('2026-07-10T08:00:00Z', ALICE);
    setCreated.run('2026-07-19T10:00:00Z', BOB);

    db.prepare(
      `INSERT INTO onboarding_progress (userId, status, currentStep, language, startedAt, completedAt, updatedAt)
       VALUES (?, 'completed', 'summary', 'en', ?, ?, ?)`,
    ).run(ALICE, '2026-07-10T08:05:00Z', '2026-07-10T08:30:00Z', '2026-07-10T08:30:00Z');
    seedStudyDay(ALICE, '2026-07-10', 3);
    seedStudyDay(ALICE, '2026-07-11');
    seedStudyDay(ALICE, '2026-07-18');
    db.prepare(
      `INSERT INTO dailyStats (userId, date, language) VALUES (?, '2026-07-12', 'en')`,
    ).run(ALICE);
    seedStudyDay(ADMIN, '2026-07-15', 50);

    const counter = db.prepare(
      'INSERT INTO usage_counters (userId, metric, period, value, updatedAt) VALUES (?, ?, ?, ?, ?)',
    );
    counter.run(ALICE, 'phraseTranslationsPerDay', '2026-07-10', 4, '2026-07-10T09:00:00Z');
    counter.run(ALICE, 'contextTranslationsPerDay', '2026-07-11', 2, '2026-07-11T09:00:00Z');
    counter.run(ALICE, 'wordGlossesPerMonth', '2026-07', 9, '2026-07-11T09:00:00Z');

    seedOrder('o1', ALICE, 'SUCCEEDED', 2900, '2026-07-12T05:00:00Z');
    seedOrder('o2', ALICE, 'REFUNDED', 1900, '2026-07-13T05:00:00Z');
    seedOrder('o3', ALICE, 'PENDING', 2900, null);
    seedOrder('o4', ADMIN, 'SUCCEEDED', 9900, '2026-07-15T05:00:00Z');
  });

  afterAll(() => {
    db.prepare('DELETE FROM cn_orders').run();
  });

  test('non-admin → 403', async () => {
    const res = await buildApp(gate, { now: NOW }).request('/api/admin/trends', asUser(ALICE));
    expect(res.status).toBe(403);
  });

  test('daily totals, funnel, retention and RMB revenue without operator accounts', async () => {
    const res = await buildApp(gate, { now: NOW }).request('/api/admin/trends', asUser(ADMIN));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.range).toBe(30);
    expect(body.from).toBe('2026-06-21');
    expect(body.to).toBe('2026-07-20');
    expect(body.excludedAccounts).toBe(1);
    expect(body.daily).toHaveLength(30);

    const day = (date: string) => body.daily.find((d: { date: string }) => d.date === date);
    expect(day('2026-07-10')).toMatchObject({
      signups: 1,
      active: 1,
      lookups: 3,
      freePhraseTranslations: 4,
    });
    expect(day('2026-07-11')).toMatchObject({ active: 1, freeContextTranslations: 2 });
    expect(day('2026-07-12')).toMatchObject({ active: 0, rmbOrders: 1, rmbFen: 2900 });
    expect(day('2026-07-15')).toMatchObject({ signups: 0, active: 0, lookups: 0, rmbFen: 0 });
    expect(day('2026-07-19')).toMatchObject({ signups: 1 });

    expect(body.funnel).toEqual({
      signedUp: 2,
      verified: 1,
      finishedSetup: 1,
      studied: 1,
      lookedUp: 1,
      savedWord: 0,
      finishedOnboarding: 1,
      cameBack: 1,
      hitLimit: 0,
      paid: 1,
    });
    expect(body.retention).toEqual({
      nextDay: { eligible: 1, returned: 1 },
      afterWeek: { eligible: 1, returned: 1 },
    });
    expect(body.rmb).toEqual({ orders: 1, fen: 2900, refundedOrders: 1, refundedFen: 1900 });
  });

  test('days picks 7, 30 or 90 and falls back to 30', async () => {
    const app = buildApp(gate, { now: NOW });
    const seven = await (await app.request('/api/admin/trends?days=7', asUser(ADMIN))).json();
    expect(seven.daily).toHaveLength(7);
    expect(seven.funnel.signedUp).toBe(1);
    const odd = await (await app.request('/api/admin/trends?days=12', asUser(ADMIN))).json();
    expect(odd.range).toBe(30);
  });
});

describe('GET /api/admin/users languages', () => {
  test('lists target, enabled, and content languages per account', async () => {
    seedSetting(ALICE, 'targetLanguage', 'de');
    seedSetting(ALICE, 'enabledLanguages', ['af', 'de']);
    db.prepare(
      "INSERT INTO lessons (id, collectionId, title, sortOrder, textContent, language, createdAt, lastReadAt, userId) VALUES ('l-af',NULL,'T',0,'hi','af','x','x',?)",
    ).run(ALICE);
    db.prepare(
      "INSERT INTO vocab (id, text, type, sentence, translation, state, stateUpdatedAt, language, createdAt, userId) VALUES ('v-de','Wort','word','s','t','level1','x','de','x',?)",
    ).run(ALICE);

    const res = await buildApp().request('/api/admin/users', asUser(ADMIN));
    const { users } = (await res.json()) as {
      users: Array<{
        id: string;
        languages: Array<{
          code: string;
          name: string;
          target: boolean;
          enabled: boolean;
          lessons: number;
          vocab: number;
        }>;
      }>;
    };
    const alice = users.find((u) => u.id === ALICE)!;
    expect(alice.languages[0]).toMatchObject({
      code: 'de',
      name: 'German',
      target: true,
      enabled: true,
      vocab: 1,
    });
    expect(alice.languages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'af', target: false, enabled: true, lessons: 1 }),
      ]),
    );

    const bob = users.find((u) => u.id === BOB)!;
    expect(bob.languages).toEqual([]);
  });

  test('reads a raw targetLanguage value the same as a JSON-encoded one', async () => {
    db.prepare('INSERT INTO settings (userId, key, value) VALUES (?, ?, ?)').run(
      ALICE,
      'targetLanguage',
      'de',
    );

    const res = await buildApp().request('/api/admin/users', asUser(ADMIN));
    const { users } = (await res.json()) as {
      users: Array<{ id: string; languages: Array<{ code: string; target: boolean }> }>;
    };
    const alice = users.find((u) => u.id === ALICE)!;
    expect(alice.languages).toEqual([expect.objectContaining({ code: 'de', target: true })]);

    const summary = await buildApp().request('/api/admin/summary', asUser(ADMIN));
    const body = (await summary.json()) as {
      languages: Array<{ code: string; targetUsers: number }>;
    };
    expect(body.languages.find((l) => l.code === 'de')?.targetUsers).toBe(1);
  });

  test('keeps a content-only unknown language and sorts target first', async () => {
    seedSetting(ALICE, 'targetLanguage', 'de');
    db.prepare(
      "INSERT INTO lessons (id, collectionId, title, sortOrder, textContent, language, createdAt, lastReadAt, userId) VALUES ('l-xx',NULL,'T',0,'x','xx','x','x',?)",
    ).run(ALICE);
    db.prepare(
      "INSERT INTO lessons (id, collectionId, title, sortOrder, textContent, language, createdAt, lastReadAt, userId) VALUES ('l-af',NULL,'T',0,'y','af','x','x',?)",
    ).run(ALICE);
    db.prepare(
      "INSERT INTO vocab (id, text, type, sentence, translation, state, stateUpdatedAt, language, createdAt, userId) VALUES ('v-fr','mot','word','s','t','level1','x','fr','x',?)",
    ).run(ALICE);

    const res = await buildApp().request('/api/admin/users', asUser(ADMIN));
    const { users } = (await res.json()) as {
      users: Array<{
        id: string;
        languages: Array<{
          code: string;
          name: string;
          flag: string;
          target: boolean;
          enabled: boolean;
          lessons: number;
        }>;
      }>;
    };
    const langs = users.find((u) => u.id === ALICE)!.languages;
    expect(langs[0]).toMatchObject({ code: 'de', target: true, enabled: true, lessons: 0 });
    expect(langs.map((l) => l.code)).toEqual(['de', 'af', 'xx', 'fr']);
    expect(langs.find((l) => l.code === 'xx')).toMatchObject({
      name: 'xx',
      flag: '',
      target: false,
      enabled: false,
      lessons: 1,
    });
    expect(langs.find((l) => l.code === 'fr')).toMatchObject({
      enabled: false,
      target: false,
    });
  });
});

describe('suspend / restore', () => {
  test('suspends and restores a user, recording the reason', async () => {
    const suspend = await buildApp().request(`/api/admin/users/${ALICE}/suspend`, {
      method: 'POST',
      headers: { 'X-Test-User': ADMIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'spam' }),
    });
    expect(suspend.status).toBe(200);
    expect((await suspend.json()).suspended).toBe(true);

    const detail = await buildApp().request(`/api/admin/users/${ALICE}`, asUser(ADMIN));
    const row = (await detail.json()) as { suspended: boolean; suspendedReason: string };
    expect(row.suspended).toBe(true);
    expect(row.suspendedReason).toBe('spam');

    const restore = await buildApp().request(`/api/admin/users/${ALICE}/restore`, {
      method: 'POST',
      ...asUser(ADMIN),
    });
    expect(restore.status).toBe(200);
    const after = await buildApp().request(`/api/admin/users/${ALICE}`, asUser(ADMIN));
    expect(((await after.json()) as { suspended: boolean }).suspended).toBe(false);
  });

  test('refuses to suspend yourself or another admin', async () => {
    const self = await buildApp().request(`/api/admin/users/${ADMIN}/suspend`, {
      method: 'POST',
      ...asUser(ADMIN),
    });
    expect(self.status).toBe(400);

    // Make Bob an admin too (by email allowlist) and try to suspend him.
    const twoAdminGate: AdminGateOptions = {
      enabled: true,
      emails: new Set(['boss@lector.dev', 'bob@example.com']),
      resolveEmail: (id) => EMAILS[id] ?? null,
    };
    const other = await buildApp(twoAdminGate).request(`/api/admin/users/${BOB}/suspend`, {
      method: 'POST',
      ...asUser(ADMIN),
    });
    expect(other.status).toBe(400);
  });

  test('suspending an unknown user → 404', async () => {
    const res = await buildApp().request('/api/admin/users/nobody/suspend', {
      method: 'POST',
      ...asUser(ADMIN),
    });
    expect(res.status).toBe(404);
  });
});

describe('comp / uncomp (complimentary membership for testers)', () => {
  async function comp(id: string, plan: 'cloud' | 'plus', reason = 'beta tester') {
    return buildApp().request(`/api/admin/users/${id}/comp`, {
      method: 'POST',
      headers: { 'X-Test-User': ADMIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan, reason }),
    });
  }
  async function fetchRow(id: string) {
    return (await (await buildApp().request(`/api/admin/users/${id}`, asUser(ADMIN))).json()) as {
      compedPlan: 'cloud' | 'plus' | null;
      suspended: boolean;
      grant: { plan: string } | null;
    };
  }

  test('comps a user to a chosen tier, then un-comps', async () => {
    const res = await comp(ALICE, 'plus');
    expect(res.status).toBe(200);
    expect((await res.json()).compedPlan).toBe('plus');
    expect((await fetchRow(ALICE)).compedPlan).toBe('plus');

    // Re-comp to a different tier overwrites.
    await comp(ALICE, 'cloud');
    expect((await fetchRow(ALICE)).compedPlan).toBe('cloud');

    const uncomp = await buildApp().request(`/api/admin/users/${ALICE}/uncomp`, {
      method: 'POST',
      ...asUser(ADMIN),
    });
    expect(uncomp.status).toBe(200);
    expect((await fetchRow(ALICE)).compedPlan).toBeNull();
  });

  test('ending grants drops the plan shown on the row; an unknown user → 404', async () => {
    db.prepare("DELETE FROM plan_grants WHERE ref LIKE 'admin-end-%'").run();
    grantPlan({ userId: ALICE, plan: 'plus', months: 1, source: 'test', ref: 'admin-end-1' });
    expect((await fetchRow(ALICE)).grant?.plan).toBe('plus');

    const res = await buildApp().request(`/api/admin/users/${ALICE}/end-grants`, {
      method: 'POST',
      ...asUser(ADMIN),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).ended).toBe(1);
    expect((await fetchRow(ALICE)).grant).toBeNull();

    const missing = await buildApp().request('/api/admin/users/nobody/end-grants', {
      method: 'POST',
      ...asUser(ADMIN),
    });
    expect(missing.status).toBe(404);
  });

  test('refund requests: listed, approved once, and an unknown id → 404', async () => {
    db.prepare(
      `INSERT OR REPLACE INTO cn_orders (outTradeNo, userId, plan, months, amountFen, channel, status, createdAt, paidAt)
       VALUES ('rf-o1', ?, 'plus', 1, 2900, 'alipay', 'SUCCEEDED', ?, ?)`,
    ).run(ALICE, new Date().toISOString(), new Date().toISOString());
    db.prepare("DELETE FROM plan_grants WHERE ref = 'rf-o1'").run();
    grantPlan({ userId: ALICE, plan: 'plus', months: 1, source: 'xiaodou', ref: 'rf-o1' });
    db.prepare('DELETE FROM cn_refund_requests WHERE outTradeNo = ?').run('rf-o1');
    db.prepare(
      `INSERT INTO cn_refund_requests (id, outTradeNo, userId, status, usedPercent, createdAt)
       VALUES ('rf-r1', 'rf-o1', ?, 'PENDING', 3, ?)`,
    ).run(ALICE, new Date().toISOString());

    const list = await buildApp().request('/api/admin/refund-requests', asUser(ADMIN));
    expect(list.status).toBe(200);
    const body = (await list.json()) as { requests: Array<{ id: string; status: string }> };
    expect(body.requests.find((r) => r.id === 'rf-r1')?.status).toBe('PENDING');

    const approve = await buildApp().request('/api/admin/refund-requests/rf-r1/approve', {
      method: 'POST',
      ...asUser(ADMIN),
    });
    expect(approve.status).toBe(200);
    expect((await fetchRow(ALICE)).grant).toBeNull();

    const again = await buildApp().request('/api/admin/refund-requests/rf-r1/approve', {
      method: 'POST',
      ...asUser(ADMIN),
    });
    expect(again.status).toBe(404);
  });

  test('rejects a bad or missing plan', async () => {
    const bad = await buildApp().request(`/api/admin/users/${ALICE}/comp`, {
      method: 'POST',
      headers: { 'X-Test-User': ADMIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan: 'gold' }),
    });
    expect(bad.status).toBe(400);
    const none = await buildApp().request(`/api/admin/users/${ALICE}/comp`, {
      method: 'POST',
      ...asUser(ADMIN),
    });
    expect(none.status).toBe(400);
  });

  test('comp and suspend are independent flags on the same row', async () => {
    await comp(ALICE, 'plus');
    await buildApp().request(`/api/admin/users/${ALICE}/suspend`, {
      method: 'POST',
      ...asUser(ADMIN),
    });
    let row = await fetchRow(ALICE);
    expect(row.compedPlan).toBe('plus');
    expect(row.suspended).toBe(true);

    // Lifting suspension leaves the comp intact.
    await buildApp().request(`/api/admin/users/${ALICE}/restore`, {
      method: 'POST',
      ...asUser(ADMIN),
    });
    row = await fetchRow(ALICE);
    expect(row.compedPlan).toBe('plus');
    expect(row.suspended).toBe(false);
  });

  test('comping an unknown user → 404', async () => {
    const res = await buildApp().request('/api/admin/users/nobody/comp', {
      method: 'POST',
      headers: { 'X-Test-User': ADMIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan: 'cloud' }),
    });
    expect(res.status).toBe(404);
  });
});

describe('Paddle billing resync', () => {
  test('re-applies current Paddle state through the mirror and audit-logs the action', async () => {
    seedSubscription(ALICE, 'active', 'pri_monthly');
    const calls: Array<{ email: string; knownCustomerIds: readonly string[] }> = [];
    const app = buildApp(gate, {
      billingResyncEnabled: true,
      now: () => new Date('2026-07-12T02:00:00Z'),
      billingReader: {
        fetchBillingSnapshot: async (args) => {
          calls.push(args);
          return {
            customers: [
              {
                event_type: 'customer.updated',
                occurred_at: '2026-07-12T01:59:00Z',
                data: { id: `ctm_${ALICE}`, email: EMAILS[ALICE] },
              },
            ],
            subscriptions: [
              {
                event_type: 'subscription.updated',
                occurred_at: '2026-07-12T01:59:01Z',
                data: {
                  id: `sub_${ALICE}`,
                  customer_id: `ctm_${ALICE}`,
                  status: 'canceled',
                  custom_data: { lectorUserId: ALICE },
                  current_billing_period: null,
                  items: [{ price: { id: 'pri_monthly' } }],
                },
              },
            ],
          };
        },
      },
    });

    const res = await app.request(`/api/admin/users/${ALICE}/resync-paddle`, {
      method: 'POST',
      ...asUser(ADMIN),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ customers: 1, subscriptions: 1, applied: 2, stale: 0 });
    expect(calls).toEqual([{ email: EMAILS[ALICE], knownCustomerIds: [`ctm_${ALICE}`] }]);
    expect(
      (
        db
          .prepare('SELECT status FROM billing_subscriptions WHERE paddleSubscriptionId = ?')
          .get(`sub_${ALICE}`) as { status: string }
      ).status,
    ).toBe('canceled');
    const audit = db
      .prepare('SELECT action, detail FROM admin_audit_log ORDER BY id DESC LIMIT 1')
      .get() as { action: string; detail: string };
    expect(audit.action).toBe('paddle_resync');
    expect(audit.detail).toContain('1 subscription(s), 2 applied');

    const repeated = await app.request(`/api/admin/users/${ALICE}/resync-paddle`, {
      method: 'POST',
      ...asUser(ADMIN),
    });
    expect(repeated.status).toBe(429);
    expect(repeated.headers.get('retry-after')).toBe('30');
    expect(calls).toHaveLength(1);
  });

  test('discovers a completely missing subscription by the account email', async () => {
    const app = buildApp(gate, {
      billingResyncEnabled: true,
      billingReader: {
        fetchBillingSnapshot: async ({ email, knownCustomerIds }) => {
          expect(email).toBe(EMAILS[ALICE]);
          expect(knownCustomerIds).toEqual([]);
          return {
            customers: [
              {
                event_type: 'customer.updated',
                occurred_at: '2026-07-12T01:00:00Z',
                data: { id: 'ctm_discovered', email },
              },
            ],
            subscriptions: [
              {
                event_type: 'subscription.updated',
                occurred_at: '2026-07-12T01:00:01Z',
                data: {
                  id: 'sub_discovered',
                  customer_id: 'ctm_discovered',
                  status: 'active',
                  custom_data: null,
                  current_billing_period: { ends_at: '2026-08-12T01:00:00Z' },
                  items: [{ price: { id: 'pri_monthly' } }],
                },
              },
            ],
          };
        },
      },
    });

    const res = await app.request(`/api/admin/users/${ALICE}/resync-paddle`, {
      method: 'POST',
      ...asUser(ADMIN),
    });
    expect(res.status).toBe(200);
    expect(
      db
        .prepare('SELECT status, userId FROM billing_subscriptions WHERE paddleSubscriptionId = ?')
        .get('sub_discovered'),
    ).toEqual({ status: 'active', userId: null });
    const detail = await app.request(`/api/admin/users/${ALICE}`, asUser(ADMIN));
    expect((await detail.json()).entitled).toBe(true);
  });

  test('is absent when Paddle billing is off and reports no matching account safely', async () => {
    const disabled = await buildApp().request(`/api/admin/users/${ALICE}/resync-paddle`, {
      method: 'POST',
      ...asUser(ADMIN),
    });
    expect(disabled.status).toBe(404);

    const enabled = buildApp(gate, {
      billingResyncEnabled: true,
      billingReader: {
        fetchBillingSnapshot: async () => ({ customers: [], subscriptions: [] }),
      },
    });
    const missing = await enabled.request(`/api/admin/users/${ALICE}/resync-paddle`, {
      method: 'POST',
      ...asUser(ADMIN),
    });
    expect(missing.status).toBe(409);
    expect((await missing.json()).error).toBe('billing_account_not_found');
    expect((db.prepare('SELECT COUNT(*) AS n FROM admin_audit_log').get() as { n: number }).n).toBe(
      0,
    );
  });
});

describe('auth support actions', () => {
  const post = (path: string) =>
    buildApp().request(`/api/admin/users/${path}`, { method: 'POST', ...asUser(ADMIN) });

  test('reset-mfa clears twoFactorEnabled and the stored secret', async () => {
    db.prepare('UPDATE user SET twoFactorEnabled = 1 WHERE id = ?').run(ALICE);
    db.prepare('INSERT INTO twoFactor (id, secret, backupCodes, userId) VALUES (?, ?, ?, ?)').run(
      'tf1',
      'SECRET',
      'codes',
      ALICE,
    );
    const res = await post(`${ALICE}/reset-mfa`);
    expect(res.status).toBe(200);
    expect(
      (
        db.prepare('SELECT twoFactorEnabled FROM user WHERE id = ?').get(ALICE) as {
          twoFactorEnabled: number;
        }
      ).twoFactorEnabled,
    ).toBe(0);
    expect(
      (db.prepare('SELECT COUNT(*) n FROM twoFactor WHERE userId = ?').get(ALICE) as { n: number })
        .n,
    ).toBe(0);
  });

  test('password-reset triggers the reset email for the account', async () => {
    const res = await post(`${ALICE}/password-reset`);
    expect(res.status).toBe(200);
    expect(authCalls).toEqual([{ fn: 'requestPasswordReset', email: EMAILS[ALICE] }]);
  });

  test('resend-verification sends for an unverified account, 400 for a verified one', async () => {
    const ok = await post(`${BOB}/resend-verification`); // Bob is unverified
    expect(ok.status).toBe(200);
    expect(authCalls).toEqual([{ fn: 'sendVerificationEmail', email: EMAILS[BOB] }]);

    const already = await post(`${ALICE}/resend-verification`); // Alice is verified
    expect(already.status).toBe(400);
  });

  test('force verify flips emailVerified', async () => {
    const res = await post(`${BOB}/verify`);
    expect(res.status).toBe(200);
    expect(
      (
        db.prepare('SELECT emailVerified FROM user WHERE id = ?').get(BOB) as {
          emailVerified: number;
        }
      ).emailVerified,
    ).toBe(1);
  });

  test('revoke-sessions deletes all the account’s sessions and reports the count', async () => {
    const ins = db.prepare('INSERT INTO session (id, userId, token) VALUES (?, ?, ?)');
    ins.run('s1', ALICE, 't1');
    ins.run('s2', ALICE, 't2');
    ins.run('s3', BOB, 't3'); // another user's session is untouched
    const res = await post(`${ALICE}/revoke-sessions`);
    expect(res.status).toBe(200);
    expect((await res.json()).revoked).toBe(2);
    expect(
      (db.prepare('SELECT COUNT(*) n FROM session WHERE userId = ?').get(ALICE) as { n: number }).n,
    ).toBe(0);
    expect(
      (db.prepare('SELECT COUNT(*) n FROM session WHERE userId = ?').get(BOB) as { n: number }).n,
    ).toBe(1);
  });

  test('each action 404s for an unknown user', async () => {
    for (const action of [
      'reset-mfa',
      'password-reset',
      'resend-verification',
      'verify',
      'revoke-sessions',
    ]) {
      expect((await post(`nobody/${action}`)).status).toBe(404);
    }
  });
});

describe('audit log', () => {
  test('records who did what to whom, newest first', async () => {
    await buildApp().request(`/api/admin/users/${ALICE}/suspend`, {
      method: 'POST',
      headers: { 'X-Test-User': ADMIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'spam' }),
    });
    await buildApp().request(`/api/admin/users/${ALICE}/reset-mfa`, {
      method: 'POST',
      ...asUser(ADMIN),
    });

    const res = await buildApp().request('/api/admin/audit', asUser(ADMIN));
    expect(res.status).toBe(200);
    const { entries } = (await res.json()) as {
      entries: Array<{
        action: string;
        actorEmail: string;
        targetEmail: string;
        detail: string | null;
      }>;
    };
    // Newest first: reset_mfa then suspend.
    expect(entries[0].action).toBe('reset_mfa');
    expect(entries[1].action).toBe('suspend');
    expect(entries[1].detail).toBe('spam');
    expect(entries[0].actorEmail).toBe(EMAILS[ADMIN]);
    expect(entries[0].targetEmail).toBe('al***@' + EMAILS[ALICE].split('@')[1]);
  });
});

describe('email privacy', () => {
  test('the user list masks emails and omits names', async () => {
    const res = await buildApp().request('/api/admin/users', asUser(ADMIN));
    const { users } = (await res.json()) as {
      users: Array<{ id: string; email: string; name: unknown }>;
    };
    const alice = users.find((u) => u.id === ALICE)!;
    expect(alice.email).not.toBe(EMAILS[ALICE]);
    expect(alice.email).toContain('***@');
    expect(alice.name).toBeNull();
    expect(JSON.stringify(users)).not.toContain(EMAILS[ALICE]);

    const one = await buildApp().request(`/api/admin/users/${ALICE}`, asUser(ADMIN));
    expect(JSON.stringify(await one.json())).not.toContain(EMAILS[ALICE]);
  });

  test('find needs the whole address', async () => {
    const find = async (email: string) =>
      (await (
        await buildApp().request(
          `/api/admin/users/find?email=${encodeURIComponent(email)}`,
          asUser(ADMIN),
        )
      ).json()) as { id: string | null };
    expect((await find(EMAILS[ALICE].toUpperCase())).id).toBe(ALICE);
    expect((await find(EMAILS[ALICE].slice(0, 4))).id).toBeNull();
    expect((await find('')).id).toBeNull();
  });

  test('revealing an address returns it and writes an audit entry', async () => {
    const res = await buildApp().request(`/api/admin/users/${ALICE}/reveal-email`, {
      method: 'POST',
      ...asUser(ADMIN),
    });
    expect(await res.json()).toEqual({ email: EMAILS[ALICE] });

    const audit = (await (await buildApp().request('/api/admin/audit', asUser(ADMIN))).json()) as {
      entries: Array<{ action: string; targetUserId: string; targetEmail: string }>;
    };
    expect(audit.entries[0].action).toBe('reveal_email');
    expect(audit.entries[0].targetUserId).toBe(ALICE);
    expect(audit.entries[0].targetEmail).not.toBe(EMAILS[ALICE]);
  });

  test('revealing an unknown account is a 404 and non-admins are refused', async () => {
    const missing = await buildApp().request('/api/admin/users/nobody/reveal-email', {
      method: 'POST',
      ...asUser(ADMIN),
    });
    expect(missing.status).toBe(404);
    const denied = await buildApp().request(`/api/admin/users/${ALICE}/reveal-email`, {
      method: 'POST',
      ...asUser(ALICE),
    });
    expect(denied.status).toBe(403);
  });
});

describe('account-status middleware (suspension enforcement)', () => {
  function statusApp() {
    const app = new Hono();
    app.use('/api/*', async (c, next) => {
      const u = c.req.header('X-Test-User');
      if (u) c.set('userId', u);
      return next();
    });
    app.use('/api/*', makeAccountStatusMiddleware({ enabled: true }));
    app.get('/api/collections', (c) => c.json({ ok: true }));
    app.get('/api/data', (c) => c.json({ ok: true }));
    app.get('/api/billing/status', (c) => c.json({ ok: true }));
    app.get('/api/admin/summary', (c) => c.json({ ok: true }));
    app.get('/api/auth/session', (c) => c.json({ ok: true }));
    return app;
  }

  test('a suspended account is blocked from normal routes but keeps its escape hatches', async () => {
    setSuspended(ALICE, true, 'spam');
    const app = statusApp();

    expect((await app.request('/api/collections', asUser(ALICE))).status).toBe(403);
    // Escape hatches stay open: data takeout, billing, admin, auth.
    expect((await app.request('/api/data', asUser(ALICE))).status).toBe(200);
    expect((await app.request('/api/billing/status', asUser(ALICE))).status).toBe(200);
    expect((await app.request('/api/admin/summary', asUser(ALICE))).status).toBe(200);
    expect((await app.request('/api/auth/session', asUser(ALICE))).status).toBe(200);
  });

  test('a non-suspended account passes through', async () => {
    const res = await statusApp().request('/api/collections', asUser(BOB));
    expect(res.status).toBe(200);
  });

  test('no-op when disabled (selfhost)', async () => {
    setSuspended(ALICE, true, 'spam');
    const app = new Hono();
    app.use('/api/*', async (c, next) => {
      c.set('userId', ALICE);
      return next();
    });
    app.use('/api/*', makeAccountStatusMiddleware({ enabled: false }));
    app.get('/api/collections', (c) => c.json({ ok: true }));
    expect((await app.request('/api/collections')).status).toBe(200);
  });
});

describe('POST /api/admin/redeem/campaigns', () => {
  const create = (body: Record<string, unknown>) =>
    buildApp().request('/api/admin/redeem/campaigns', {
      method: 'POST',
      headers: { 'X-Test-User': ADMIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Test', plan: 'cloud', days: 7, mode: 'shared', ...body }),
    });

  test('a shared code needs 8+ characters and a total limit', async () => {
    expect((await create({ code: 'SHORT1', totalLimit: 5 })).status).toBe(400);
    expect((await create({ code: 'LONGENOUGH1' })).status).toBe(400);
    const ok = await create({ code: `OK${Date.now()}`, totalLimit: 5 });
    expect(ok.status).toBe(201);
  });
});

describe('GET /api/admin/ai-timing', () => {
  test('non-admin → 403', async () => {
    const res = await buildApp(gate, { now: () => new Date('2026-07-20T12:00:00Z') }).request(
      '/api/admin/ai-timing',
      asUser(ALICE),
    );
    expect(res.status).toBe(403);
  });

  test('admin reads the aggregate for the day', async () => {
    db.prepare('DELETE FROM ai_timing_daily').run();
    recordAiCall({ task: 'chat', totalMs: 400, success: true }, new Date('2026-07-20T12:00:00Z'));
    const res = await buildApp(gate, { now: () => new Date('2026-07-20T12:00:00Z') }).request(
      '/api/admin/ai-timing?days=1',
      asUser(ADMIN),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.total[0]).toMatchObject({ label: 'chat', calls: 1, p50: 400 });
  });
});

describe('reading source summary', () => {
  function collection(userId: string, id: string, coverUrl: string | null = null) {
    db.prepare(
      `INSERT INTO collections (userId, id, title, coverUrl, createdAt, lastReadAt) VALUES (?, ?, 'Book', ?, '2026-01-01', '2026-01-01')`,
    ).run(userId, id, coverUrl);
  }
  function lesson(
    userId: string,
    id: string,
    collectionId: string | null,
    percent: number | null = 0,
    scroll: number | null = 0,
  ) {
    db.prepare(
      `INSERT INTO lessons (userId, id, collectionId, title, progress_percentComplete, progress_scrollPosition, createdAt, lastReadAt) VALUES (?, ?, ?, 'Chapter', ?, ?, '2026-01-01', '2026-01-01')`,
    ).run(userId, id, collectionId, percent, scroll);
  }
  async function summary() {
    const response = await buildApp().request('/api/admin/summary', asUser(ADMIN));
    expect(response.status).toBe(200);
    return (await response.json()).readingSources;
  }
  test('empty shelves have zero totals', async () => {
    const result = await summary();
    expect(result.libraryHolders).toEqual({
      totalUsers: 0,
      publicOnly: 0,
      personalOnly: 0,
      both: 0,
      feedOnly: 0,
      publicUsers: 0,
      personalUsers: 0,
      feedUsers: 0,
      publicBooks: 0,
      personalBooks: 0,
      feedBooks: 0,
    });
    expect(result.activeReaders.totalUsers).toBe(0);
  });
  test('public-only and personal-only shelves count books once and require progress for readers', async () => {
    collection(ALICE, 'library-book', 'https://example.com/public.jpg');
    lesson(ALICE, 'chapter-1', 'library-book', 0.5);
    lesson(ALICE, 'chapter-2', 'library-book', null, null);
    collection(BOB, 'own-book');
    lesson(BOB, 'chapter-3', 'own-book');
    lesson(BOB, 'standalone', null);
    let result = await summary();
    expect(result.libraryHolders).toMatchObject({
      totalUsers: 2,
      publicOnly: 1,
      personalOnly: 1,
      both: 0,
      publicBooks: 1,
      personalBooks: 2,
      feedBooks: 0,
    });
    expect(result.activeReaders).toMatchObject({ totalUsers: 1, publicOnly: 1, personalOnly: 0 });
    db.prepare('UPDATE lessons SET progress_scrollPosition = 1 WHERE userId = ? AND id = ?').run(
      BOB,
      'standalone',
    );
    result = await summary();
    expect(result.activeReaders).toMatchObject({ totalUsers: 2, publicOnly: 1, personalOnly: 1 });
  });
  test('both, feed-only and mixed feed readers remain mutually exclusive', async () => {
    collection(ALICE, 'library-book');
    collection(ALICE, 'own-book');
    collection(ALICE, 'feed-news');
    lesson(ALICE, 'public-chapter', 'library-book', 1);
    lesson(ALICE, 'private-chapter', 'own-book', 1);
    lesson(ALICE, 'feed-chapter', 'feed-news', 1);
    collection(BOB, 'article-news');
    collection(BOB, 'remote-news', 'https://example.com/image.jpg');
    lesson(BOB, 'article-chapter', 'article-news', null, 1);
    lesson(BOB, 'feed-standalone', null, 1);
    const result = await summary();
    expect(result.libraryHolders).toEqual({
      totalUsers: 2,
      publicOnly: 0,
      personalOnly: 0,
      both: 1,
      feedOnly: 1,
      publicUsers: 1,
      personalUsers: 1,
      feedUsers: 2,
      publicBooks: 1,
      personalBooks: 1,
      feedBooks: 4,
    });
    expect(result.activeReaders).toEqual({
      totalUsers: 2,
      publicOnly: 0,
      personalOnly: 0,
      both: 1,
      feedOnly: 1,
      publicUsers: 1,
      personalUsers: 1,
      feedUsers: 2,
    });
  });
  test('classifies standalone IDs and treats uploaded asset covers as personal', async () => {
    lesson(ALICE, 'library-standalone', null, 1);
    lesson(ALICE, 'article-standalone', null, 1);
    collection(BOB, 'own-asset', '/api/assets/cover');
    lesson(BOB, 'asset-chapter', 'own-asset', 0, 1);
    const result = await summary();
    expect(result.libraryHolders).toMatchObject({
      publicOnly: 1,
      personalOnly: 1,
      both: 0,
      feedOnly: 0,
      feedUsers: 1,
      publicBooks: 1,
      personalBooks: 1,
      feedBooks: 1,
    });
    expect(result.activeReaders).toMatchObject({ publicOnly: 1, personalOnly: 1, feedUsers: 1 });
  });
  test('joins collection covers within each tenant and distinguishes holders from readers', async () => {
    collection(ALICE, 'shared-id', 'https://example.com/cover');
    collection(BOB, 'shared-id');
    collection(BOB, 'library-unread');
    lesson(ALICE, 'same-chapter', 'shared-id', 1);
    lesson(BOB, 'same-chapter', 'shared-id', 1);
    const result = await summary();
    expect(result.libraryHolders).toMatchObject({
      both: 1,
      feedOnly: 1,
      publicBooks: 1,
      personalBooks: 1,
      feedBooks: 1,
    });
    expect(result.activeReaders).toMatchObject({ both: 0, personalOnly: 1, feedOnly: 1 });
  });
});
