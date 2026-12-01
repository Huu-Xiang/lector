import '../test-guard';
import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import { makeNativeSessionRoutes } from './native-session';
import { NativeSessions, migrateNativeSessions } from '../lib/native-sessions';
import { makeSessionMiddleware } from '../lib/session';
import { makePatMiddleware } from '../lib/auth';
import { makeAccountStatusMiddleware } from '../lib/admin';
import { makeBillingMiddleware } from '../lib/billing';

test('proof routes compose with expired access, suspension and billing gates; native profile is normalized', async () => {
  const database = new Database(':memory:');
  database.exec(`CREATE TABLE user (id TEXT PRIMARY KEY, name TEXT, email TEXT, emailVerified INTEGER, twoFactorEnabled INTEGER, createdAt TEXT);
    CREATE TABLE session (id TEXT PRIMARY KEY, userId TEXT, expiresAt TEXT);
    INSERT INTO user VALUES ('device-test','Test','test@example.test',1,0,'2026-01-01');
    INSERT INTO session VALUES ('parent','device-test','2999-01-01');`);
  migrateNativeSessions(database);
  let now = Date.now();
  let suspended = false;
  const devices = new NativeSessions(
    database,
    'https://readfox.app',
    () => now,
    () => suspended,
  );
  const credentials = devices.issue('device-test', 'parent');
  const app = new Hono();
  app.use(
    '*',
    makeSessionMiddleware(true, () => {
      throw new Error('No cookie required');
    }),
  );
  app.use(
    '*',
    makePatMiddleware(true, () => devices),
  );
  app.use('*', makeAccountStatusMiddleware({ enabled: true, checkSuspended: () => suspended }));
  app.use(
    '*',
    makeBillingMiddleware({
      enforced: true,
      freeTierEnabled: false,
      exemptEmails: new Set(),
      resolveEmail: () => null,
    }),
  );
  app.route(
    '/api/native-session',
    makeNativeSessionRoutes(() => devices, true, database),
  );
  const proof = (
    action: string,
    token = credentials.refreshToken,
    extra: Record<string, string> = {},
  ) =>
    app.request('/api/native-session/' + action, {
      method: 'POST',
      headers: {
        Origin: 'capacitor://localhost',
        'x-readfox-auth-transport': 'device-v1',
        'Content-Type': 'application/json',
        ...extra,
      },
      body: JSON.stringify({ refreshToken: token }),
    });
  expect((await proof('refresh', credentials.refreshToken, { Origin: 'null' })).status).toBe(401);
  expect(
    (
      await app.request('/api/native-session/refresh', {
        method: 'POST',
        headers: { Origin: 'capacitor://localhost', 'x-readfox-auth-transport': 'device-v1' },
        body: 'x'.repeat(1025),
      })
    ).status,
  ).toBe(413);
  const profile = await app.request('/api/native-session', {
    headers: { Authorization: `Bearer ${credentials.accessToken}` },
  });
  expect(profile.status).toBe(200);
  const value = (await profile.json()) as {
    user: { emailVerified: boolean };
    session: { id: string };
  };
  expect(value.user.emailVerified).toBe(true);
  expect(value.session.id).toBeDefined();
  expect(JSON.stringify(value)).not.toContain(credentials.accessToken);
  now += 300001;
  expect(
    (
      await app.request('/api/native-session', {
        headers: { Authorization: `Bearer ${credentials.accessToken}` },
      })
    ).headers.get('X-Readfox-Access-Expired'),
  ).toBe('1');
  const rotated = await proof('refresh');
  expect(rotated.status).toBe(200);
  const second = (await rotated.json()) as { refreshToken: string };
  suspended = true;
  expect((await proof('refresh', second.refreshToken)).status).toBe(401);
  expect((await proof('revoke', second.refreshToken)).status).toBe(200);
  expect((await proof('revoke', second.refreshToken)).status).toBe(200);
  expect(devices.refresh(second.refreshToken)).toBeNull();
  database.close();
});
