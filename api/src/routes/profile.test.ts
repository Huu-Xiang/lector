import '../test-guard';
import { beforeEach, afterEach, describe, expect, test } from 'bun:test';
import { db } from '../db';
import app from './profile';
import { Hono } from 'hono';
import { makeSessionMiddleware } from '../lib/session';
import type { AuthEngine } from '../lib/accounts';
import { nativeRouteAllowed } from '../lib/native-route-policy';
import { anonymousAliasNumber, weeklyLeaderboard } from '../lib/leaderboard';
import { validateSettingWrite } from '../lib/settings-keys';
import { config } from '../lib/config';

function reset() {
  db.prepare(
    "DELETE FROM settings WHERE userId = 'local' AND key IN ('customDisplayName', 'leaderboardVisible')",
  ).run();
  db.prepare("DELETE FROM user WHERE id = 'local'").run();
}

describe('profile', () => {
  let originalUser: Record<string, string | number | null> | undefined;
  beforeEach(() => {
    db.exec(
      'CREATE TABLE IF NOT EXISTS user (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, emailVerified INTEGER NOT NULL DEFAULT 0, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL)',
    );
    originalUser = db.prepare("SELECT * FROM user WHERE id = 'local'").get() as typeof originalUser;
    reset();
    db.prepare(
      'INSERT INTO user (id, name, email, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)',
    ).run('local', 'Private OAuth Name', 'secret@example.test', 0, 0);
  });
  afterEach(() => {
    reset();
    if (originalUser) {
      const columns = Object.keys(originalUser);
      db.prepare(
        `INSERT INTO user (${columns.map((key) => `"${key}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      ).run(...Object.values(originalUser));
    }
  });
  const patch = (body: unknown) =>
    app.request('/', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  test('cloud session middleware rejects unauthenticated profile access and native inventory permits intended methods', async () => {
    const cloud = new Hono();
    cloud.use(
      '*',
      makeSessionMiddleware(
        true,
        () => ({ api: { getSession: async () => null } }) as unknown as AuthEngine,
      ),
    );
    cloud.route('/api/profile', app);
    expect((await cloud.request('/api/profile')).status).toBe(401);
    expect(
      (
        await cloud.request('/api/profile', {
          method: 'PATCH',
          body: JSON.stringify({ name: 'Unauthorized' }),
        })
      ).status,
    ).toBe(401);
    expect(nativeRouteAllowed('GET', '/api/profile')).toBe(true);
    expect(nativeRouteAllowed('PATCH', '/api/profile')).toBe(true);
    expect(nativeRouteAllowed('GET', '/api/stats/leaderboard')).toBe(true);
    expect(nativeRouteAllowed('DELETE', '/api/profile')).toBe(false);
  });

  test('default public alias never uses account name or email', async () => {
    const response = await app.request('/');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const result = await response.json();
    expect(result).toMatchObject({
      name: 'Private OAuth Name',
      email: 'secret@example.test',
      customDisplayName: '',
      leaderboardVisible: true,
    });
    expect(anonymousAliasNumber('local')).toBe(result.aliasNumber);
    expect(result.aliasNumber).toBeGreaterThanOrEqual(1000);
    expect(result.aliasNumber).toBeLessThanOrEqual(9999);
    const publicJson = JSON.stringify(weeklyLeaderboard('local'));
    expect(publicJson).not.toContain('secret@example.test');
    expect(publicJson).not.toContain('Private OAuth Name');
    expect(publicJson).not.toContain('userId');
  });
  test('authenticated profile writes stay within the resolved account, including accounts without auth rows', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(config, 'authRequired')!;
    const otherId = 'profile-test-other';
    const cloud = new Hono();
    cloud.use('*', async (c, next) => {
      const userId = c.req.header('X-Test-User');
      if (userId) c.set('userId', userId);
      return next();
    });
    cloud.route('/api/profile', app);
    try {
      Object.defineProperty(config, 'authRequired', { ...descriptor, value: true });
      for (const [userId, name] of [
        ['local', 'Local Fox'],
        [otherId, 'Other Fox'],
      ]) {
        const response = await cloud.request('/api/profile', {
          method: 'PATCH',
          headers: { 'X-Test-User': userId, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, leaderboardVisible: userId === 'local' }),
        });
        expect(response.status).toBe(200);
      }
      const read = async (userId: string) =>
        (
          await cloud.request('/api/profile', {
            headers: { 'X-Test-User': userId },
          })
        ).json();
      expect(await read('local')).toMatchObject({
        name: 'Local Fox',
        customDisplayName: 'Local Fox',
        email: 'secret@example.test',
        leaderboardVisible: true,
      });
      expect(await read(otherId)).toMatchObject({
        name: '',
        customDisplayName: 'Other Fox',
        email: '',
        leaderboardVisible: false,
      });
      expect((await cloud.request('/api/profile')).status).toBe(401);
    } finally {
      Object.defineProperty(config, 'authRequired', descriptor);
      db.prepare('DELETE FROM settings WHERE userId = ?').run(otherId);
    }
  });
  test('sanitizes name, updates auth record, and clearing restores public anonymity', async () => {
    const response = await patch({ name: ' \u0000Fox\u007f \n ' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ name: 'Fox', customDisplayName: 'Fox' });
    expect(weeklyLeaderboard('local').me?.displayName).toBe('Fox');
    expect((await patch({ name: '' })).status).toBe(200);
    expect(weeklyLeaderboard('local').me).toMatchObject({ displayName: null, isAnonymous: true });
    expect((await (await app.request('/')).json()).name).toBe('Fox');
  });
  test('validates Unicode code points and all fields before writing', async () => {
    expect((await patch({ name: '🦊'.repeat(32) })).status).toBe(200);
    expect((await patch({ name: '🦊'.repeat(33), leaderboardVisible: false })).status).toBe(400);
    expect((await patch({ name: 7 })).status).toBe(400);
    expect((await patch({ name: 'Changed', leaderboardVisible: 'false' })).status).toBe(400);
    expect((await patch(null)).status).toBe(400);
    expect((await patch({ unknown: 1 })).status).toBe(400);
    expect((await app.request('/', { method: 'PATCH', body: '{' })).status).toBe(400);
    expect((await (await app.request('/')).json()).leaderboardVisible).toBe(true);
    expect(weeklyLeaderboard('local').me?.displayName).toBe('🦊'.repeat(32));
  });
  test('visibility is persisted and settings write validator enforces new shapes', async () => {
    expect((await patch({ leaderboardVisible: false })).status).toBe(200);
    expect(weeklyLeaderboard('local').me).toBeNull();
    expect(validateSettingWrite('leaderboardVisible', false)).toBeNull();
    expect(validateSettingWrite('leaderboardVisible', 'false')).not.toBeNull();
    expect(validateSettingWrite('customDisplayName', '')).toBeNull();
    expect(validateSettingWrite('customDisplayName', '🦊'.repeat(32))).toBeNull();
    expect(validateSettingWrite('customDisplayName', 'a'.repeat(33))).not.toBeNull();
  });
});
