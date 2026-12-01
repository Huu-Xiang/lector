import '../test-guard';
import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { db } from '../db';
import { activateCard, listCards } from './invites';
import { activeGrant, grantPlan } from './plan-grants';
import {
  createCampaign,
  normalizeCode,
  redeemCode,
  redeemSignupCode,
  rememberSignupCode,
} from './redeem';
import { WELCOME_CODE } from './welcome-offer';
import { defaultLifecycleDeps, sweepWeeklyRecap } from './lifecycle-email';
import type { EmailMessage } from './email';

const NOW = new Date('2026-10-15T00:00:00Z');

function campaign(over: Partial<Parameters<typeof createCampaign>[0]> = {}) {
  return createCampaign({
    name: 'test',
    plan: 'cloud',
    days: 14,
    perUserLimit: 1,
    totalLimit: null,
    expiresAt: null,
    codes: { mode: 'shared', code: `T${Math.random().toString(36).slice(2, 10)}` },
    now: NOW,
    ...over,
  });
}

function redeem(
  userId: string,
  code: string,
  over: Partial<Parameters<typeof redeemCode>[0]> = {},
) {
  return redeemCode({
    userId,
    rawCode: code,
    currentPlan: 'free',
    hasSubscription: false,
    emailVerified: true,
    now: NOW,
    ...over,
  });
}

function welcomeCampaign(over: Partial<Parameters<typeof createCampaign>[0]> = {}) {
  return campaign({
    name: 'welcome-test',
    days: 15,
    totalLimit: 1000,
    expiresAt: '2026-12-15T15:59:59.000Z',
    codes: { mode: 'shared', code: WELCOME_CODE },
    ...over,
  });
}

function dropWelcomeCampaign() {
  db.prepare('DELETE FROM redeem_uses WHERE code = ?').run(WELCOME_CODE);
  db.prepare('DELETE FROM redeem_codes WHERE code = ?').run(WELCOME_CODE);
  db.prepare("DELETE FROM redeem_campaigns WHERE name = 'welcome-test'").run();
}

beforeEach(() => {
  dropWelcomeCampaign();
  db.prepare("DELETE FROM plan_grants WHERE userId LIKE 'rd-%'").run();
  db.prepare("DELETE FROM redeem_uses WHERE userId LIKE 'rd-%'").run();
  db.prepare("DELETE FROM reward_cards WHERE userId LIKE 'rd-%'").run();
  db.prepare("DELETE FROM signup_redeem_codes WHERE userId LIKE 'rd-%'").run();
});

describe('redeem codes', () => {
  test('weekly reward survives a failed send, then redeems once through the real flow', async () => {
    db.exec('SAVEPOINT weekly_redeem_test');
    try {
      db.exec(
        `CREATE TABLE IF NOT EXISTS user (id TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT, emailVerified INTEGER, createdAt TEXT)`,
      );
      db.prepare(
        "INSERT INTO user (id,email,name,emailVerified,createdAt) VALUES ('rd-weekly','rd-weekly@example.test','Reader',1,'2026-01-01T00:00:00Z')",
      ).run();
      db.prepare(
        "INSERT INTO dailyStats (userId,date,language,minutesRead) VALUES ('rd-weekly','2026-10-06','en',1000000)",
      ).run();
      const inbox: EmailMessage[] = [];
      let attempts = 0;
      const deps = {
        ...defaultLifecycleDeps(),
        database: db,
        cloud: true,
        hasResendKey: true,
        enabled: true,
        now: () => NOW,
        send: async (message: EmailMessage) => {
          attempts++;
          if (attempts === 1) throw new Error('transient');
          inbox.push(message);
        },
      };
      await sweepWeeklyRecap(deps);
      const award = db
        .prepare(
          "SELECT redeemCode,rewardDays FROM leaderboard_weekly_awards WHERE userId='rd-weekly'",
        )
        .get() as { redeemCode: string; rewardDays: number };
      expect(award.rewardDays).toBe(6);
      await sweepWeeklyRecap(deps);
      await sweepWeeklyRecap(deps);
      expect(inbox).toHaveLength(1);
      expect(inbox[0].text).toContain(award.redeemCode);
      expect(
        db
          .prepare("SELECT COUNT(*) AS n FROM leaderboard_weekly_awards WHERE userId='rd-weekly'")
          .get(),
      ).toEqual({ n: 1 });
      const first = redeem('rd-recipient', award.redeemCode);
      expect(first).toMatchObject({
        ok: true,
        stored: false,
        grant: { plan: 'cloud', endsAt: '2026-10-21T00:00:00.000Z' },
      });
      expect(redeem('rd-other', award.redeemCode)).toEqual({ ok: false, error: 'used_up' });
    } finally {
      db.exec('ROLLBACK TO weekly_redeem_test; RELEASE weekly_redeem_test');
    }
  });
  test('a shared code grants its tier for its days, once per person', () => {
    const { codes } = campaign();
    const first = redeem('rd-a', codes[0].toLowerCase());
    expect(first).toMatchObject({ ok: true, grant: { plan: 'cloud' } });
    expect(activeGrant('rd-a', NOW)?.endsAt).toBe('2026-10-29T00:00:00.000Z');
    expect(redeem('rd-a', codes[0])).toEqual({ ok: false, error: 'already_redeemed' });
    expect(redeem('rd-b', codes[0]).ok).toBe(true);
  });

  test('batch codes are single use and look-alike free', () => {
    const { codes } = campaign({ codes: { mode: 'batch', count: 3, prefix: 'vip' } });
    expect(codes).toHaveLength(3);
    for (const code of codes) expect(code).toMatch(/^VIP[A-HJ-NP-Z2-9]{12}$/);
    expect(redeem('rd-c', codes[0]).ok).toBe(true);
    expect(redeem('rd-d', codes[0])).toEqual({ ok: false, error: 'used_up' });
  });

  test('a campaign with a higher per-person limit extends the same tier', () => {
    const { codes } = campaign({ perUserLimit: 5 });
    redeem('rd-e', codes[0]);
    redeem('rd-e', codes[0]);
    expect(activeGrant('rd-e', NOW)?.endsAt).toBe('2026-11-12T00:00:00.000Z');
  });

  test('refuses expired, over-limit and unverified cases', () => {
    const expired = campaign({ expiresAt: '2026-10-01T00:00:00.000Z' }).codes[0];
    expect(redeem('rd-f', expired)).toEqual({ ok: false, error: 'expired' });
    const capped = campaign({ totalLimit: 1 }).codes[0];
    expect(redeem('rd-f', capped).ok).toBe(true);
    expect(redeem('rd-g', capped)).toEqual({ ok: false, error: 'used_up' });
    const plus = campaign().codes[0];
    expect(redeem('rd-h', plus, { emailVerified: false })).toEqual({
      ok: false,
      error: 'email_not_verified',
    });
    expect(redeem('rd-h', 'NOPE-NOPE')).toEqual({ ok: false, error: 'invalid_code' });
  });

  test('saves a card when a higher plan is active, expiring 6 months after it ends', () => {
    grantPlan({ userId: 'rd-i', plan: 'max', days: 30, source: 'test', ref: 'rd-i-max', now: NOW });
    const { codes } = campaign();
    const result = redeem('rd-i', codes[0], { currentPlan: 'max' });
    expect(result).toMatchObject({
      ok: true,
      stored: true,
      card: { plan: 'cloud', days: 14, expiresAt: '2027-05-14T00:00:00.000Z' },
    });
    expect(activeGrant('rd-i', NOW)?.plan).toBe('max');
    expect(listCards('rd-i', NOW)).toHaveLength(1);
    expect(redeem('rd-i', codes[0])).toEqual({ ok: false, error: 'already_redeemed' });
  });

  test('saves a card for a subscriber, expiring 6 months from now', () => {
    const { codes } = campaign({ plan: 'plus' });
    const result = redeem('rd-j', codes[0], { currentPlan: 'cloud', hasSubscription: true });
    expect(result).toMatchObject({
      ok: true,
      stored: true,
      card: { plan: 'plus', expiresAt: '2027-04-15T00:00:00.000Z' },
    });
    expect(activeGrant('rd-j', NOW)).toBeNull();
  });

  test('a saved card activates later with the card rules', () => {
    const { codes } = campaign();
    const saved = redeem('rd-k', codes[0], { hasSubscription: true });
    if (!saved.ok || !saved.stored) throw new Error('expected a card');
    const base = { userId: 'rd-k', cardId: saved.card.id, now: NOW };
    expect(activateCard({ ...base, currentPlan: 'cloud', hasSubscription: true })).toEqual({
      ok: false,
      error: 'subscription_active',
    });
    expect(activateCard({ ...base, currentPlan: 'free', hasSubscription: false }).ok).toBe(true);
    expect(activeGrant('rd-k', NOW)?.plan).toBe('cloud');
  });

  test('normalizes what people type', () => {
    expect(normalizeCode(' welcome-123 ')).toBe('WELCOME123');
  });

  test('a code typed at sign-up is redeemed once the email is verified', () => {
    const { codes } = campaign({ days: 15 });
    rememberSignupCode('rd-s', codes[0].toLowerCase(), NOW);
    expect(activeGrant('rd-s', NOW)).toBeFalsy();
    expect(redeemSignupCode('rd-s', NOW)).toMatchObject({ ok: true, grant: { plan: 'cloud' } });
    expect(activeGrant('rd-s', NOW)?.endsAt).toBe('2026-10-30T00:00:00.000Z');
    expect(redeemSignupCode('rd-s', NOW)).toEqual({ ok: false, error: 'invalid_code' });
  });

  test('sign-up keeps only redeem codes, and an expired one grants nothing', () => {
    rememberSignupCode('rd-t', 'NOTACODE', NOW);
    expect(db.prepare("SELECT 1 FROM signup_redeem_codes WHERE userId = 'rd-t'").get()).toBeNull();
    const { codes } = campaign({ expiresAt: '2026-10-16T00:00:00.000Z' });
    rememberSignupCode('rd-t', codes[0], NOW);
    const later = new Date('2026-10-17T00:00:00Z');
    expect(redeemSignupCode('rd-t', later)).toEqual({ ok: false, error: 'expired' });
  });
});

describe('the welcome code on verification', () => {
  afterAll(dropWelcomeCampaign);

  test('an account with no remembered code gets the welcome plan, once', () => {
    welcomeCampaign();
    expect(redeemSignupCode('rd-w1', NOW)).toMatchObject({ ok: true, grant: { plan: 'cloud' } });
    expect(activeGrant('rd-w1', NOW)?.endsAt).toBe('2026-10-30T00:00:00.000Z');
    expect(redeemSignupCode('rd-w1', NOW)).toEqual({ ok: false, error: 'already_redeemed' });
    expect(activeGrant('rd-w1', NOW)?.endsAt).toBe('2026-10-30T00:00:00.000Z');
  });

  test('a remembered code is used and the welcome code is not added', () => {
    welcomeCampaign();
    const { codes } = campaign({ days: 7 });
    rememberSignupCode('rd-w2', codes[0], NOW);
    expect(redeemSignupCode('rd-w2', NOW)).toMatchObject({ ok: true });
    expect(activeGrant('rd-w2', NOW)?.endsAt).toBe('2026-10-22T00:00:00.000Z');
    expect(
      db
        .prepare("SELECT COUNT(*) AS n FROM redeem_uses WHERE userId = 'rd-w2' AND code = ?")
        .get(WELCOME_CODE),
    ).toEqual({ n: 0 });
  });

  test('a remembered code that fails falls back to the welcome plan and logs the failure', () => {
    welcomeCampaign();
    const { codes } = campaign({ expiresAt: '2026-10-01T00:00:00.000Z' });
    rememberSignupCode('rd-w6', codes[0], NOW);
    const logged: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void logged.push(args);
    try {
      expect(redeemSignupCode('rd-w6', NOW)).toMatchObject({ ok: true, grant: { plan: 'cloud' } });
    } finally {
      console.error = original;
    }
    expect(activeGrant('rd-w6', NOW)?.endsAt).toBe('2026-10-30T00:00:00.000Z');
    expect(String(logged[0]?.[0])).toContain('expired');
  });

  test('after the end date nothing is granted', () => {
    welcomeCampaign();
    const late = new Date('2026-12-15T16:00:00Z');
    expect(redeemSignupCode('rd-w3', late)).toEqual({ ok: false, error: 'expired' });
    expect(activeGrant('rd-w3', late)).toBeFalsy();
  });

  test('the total limit still applies', () => {
    welcomeCampaign({ totalLimit: 1 });
    expect(redeemSignupCode('rd-w4', NOW).ok).toBe(true);
    expect(redeemSignupCode('rd-w5', NOW)).toEqual({ ok: false, error: 'used_up' });
    expect(activeGrant('rd-w5', NOW)).toBeFalsy();
  });
});
