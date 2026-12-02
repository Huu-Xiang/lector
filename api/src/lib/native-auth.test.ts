import '../test-guard';
import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';
import { Hono } from 'hono';
import { createAuthEngine, runAuthMigrations } from './accounts';
import { NativeSessions } from './native-sessions';
import { makeSessionMiddleware } from './session';
import { makePatMiddleware } from './auth';
import { nativeCors } from './native-cors';
import { setEmailTransport } from './email';
import { createVocabTestReportsApp } from '../routes/vocab-test-reports';
import { makeProductAnalyticsRoutes } from '../routes/product-analytics';

const database = new Database(':memory:');
const issuer = 'https://readfox.app';
const engine = createAuthEngine({
  database,
  baseURL: issuer,
  secret: 'native-test-secret-'.repeat(3),
  trustedOrigins: [issuer],
});
const devices = new NativeSessions(database, issuer);
const app = new Hono();
app.use('*', nativeCors([issuer]));
app.use(
  '*',
  makeSessionMiddleware(true, () => engine),
);
app.use(
  '*',
  makePatMiddleware(true, () => devices),
);
app.on(['GET', 'POST'], '/api/auth/*', (c) => engine.handler(c.req.raw));
app.get('/api/bootstrap', (c) => c.json({ user: c.get('userId') }));
app.get('/api/admin/users', (c) => c.json({ leaked: true }));
app.route(
  '/api/vocab-test-reports',
  createVocabTestReportsApp({
    authRequired: true,
    isVerified: () => true,
    tryWrite: () => true,
    deliver: async () => {},
  }),
);
let recordedUser: string | undefined;
app.route(
  '/api/product-analytics',
  makeProductAnalyticsRoutes({
    authRequired: true,
    trustedOrigin: (origin) => origin === issuer,
    recordEvent: (_event, options) => {
      recordedUser = options?.userId;
      return true;
    },
  }),
);
let cookie: string;
const enabled = process.env.READFOX_NATIVE_AUTH;
beforeAll(async () => {
  process.env.READFOX_NATIVE_AUTH = '1';
  setEmailTransport(async () => {});
  await runAuthMigrations(engine);
  const response = await app.request(issuer + '/api/auth/sign-up/email', {
    method: 'POST',
    headers: { Origin: issuer, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'native-proof@example.test',
      password: 'native-pass-12345',
      name: 'Native',
    }),
  });
  expect(response.status).toBe(200);
  database.exec('UPDATE user SET emailVerified = 1');
  const login = await app.request(issuer + '/api/auth/sign-in/email', {
    method: 'POST',
    headers: { Origin: issuer, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'native-proof@example.test', password: 'native-pass-12345' }),
  });
  expect(login.status).toBe(200);
  cookie = login.headers
    .getSetCookie()
    .map((s) => s.split(';')[0])
    .join('; ');
});
afterAll(() => {
  if (enabled === undefined) delete process.env.READFOX_NATIVE_AUTH;
  else process.env.READFOX_NATIVE_AUTH = enabled;
  setEmailTransport(null);
  database.close();
});
async function handoff(transport = 'device-v1') {
  const verifier = randomBytes(32).toString('hex');
  const challenge = createHash('sha256').update(verifier).digest('hex');
  const finish = await app.request(issuer + '/api/auth/native-auth/finish', {
    method: 'POST',
    headers: {
      Origin: issuer,
      Cookie: cookie,
      'Content-Type': 'application/json',
      'x-readfox-auth-challenge': challenge,
      'x-readfox-auth-transport': transport,
    },
    body: '{}',
  });
  expect(finish.status).toBe(200);
  const { code } = (await finish.json()) as { code: string };
  return { verifier, code };
}
const redeem = (
  code: string,
  verifier: string,
  origin = 'capacitor://localhost',
  transport = 'device-v1',
) =>
  app.request(issuer + '/api/auth/native-auth/redeem', {
    method: 'POST',
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      'x-readfox-auth-code': code,
      'x-readfox-auth-verifier': verifier,
      'x-readfox-auth-transport': transport,
    },
    body: '{}',
  });
test('device-v1 finish rejects with 403 when READFOX_NATIVE_AUTH is unset while cookie handoff still works', async () => {
  const prev = process.env.READFOX_NATIVE_AUTH;
  delete process.env.READFOX_NATIVE_AUTH;
  try {
    const challenge = createHash('sha256').update(randomBytes(32).toString('hex')).digest('hex');
    const deviceFinish = await app.request(issuer + '/api/auth/native-auth/finish', {
      method: 'POST',
      headers: {
        Origin: issuer,
        Cookie: cookie,
        'Content-Type': 'application/json',
        'x-readfox-auth-challenge': challenge,
        'x-readfox-auth-transport': 'device-v1',
      },
      body: '{}',
    });
    expect(deviceFinish.status).toBe(403);

    const cookieFinish = await handoff('cookie');
    expect(cookieFinish.code).toMatch(/^[a-f0-9]{64}$/);
  } finally {
    if (prev === undefined) delete process.env.READFOX_NATIVE_AUTH;
    else process.env.READFOX_NATIVE_AUTH = prev;
  }
});

test('email-only native handoff is proof-bound, single use and has no session cookie or browser token', async () => {
  const legacy = await handoff('cookie');
  const cookieResponse = await redeem(legacy.code, legacy.verifier, issuer, 'cookie');
  expect(cookieResponse.status).toBe(200);
  expect(cookieResponse.headers.get('Set-Cookie')).toContain('session_token');
  const mismatched = await handoff();
  expect((await redeem(mismatched.code, mismatched.verifier, issuer, 'cookie')).status).toBe(401);
  const anonymousFinish = await app.request(issuer + '/api/auth/native-auth/finish', {
    method: 'POST',
    headers: {
      Origin: issuer,
      'Content-Type': 'application/json',
      'x-readfox-auth-challenge': 'a'.repeat(64),
    },
    body: '{}',
  });
  expect(anonymousFinish.status).toBe(401);
  const { code, verifier } = await handoff();
  expect((await redeem(code, '0'.repeat(64))).status).toBe(401);
  expect((await redeem(code, verifier, 'null')).status).toBe(403);
  const responses = await Promise.all([redeem(code, verifier), redeem(code, verifier)]);
  expect(responses.map((r) => r.status).sort()).toEqual([200, 401]);
  const response = responses.find((r) => r.status === 200)!;
  expect(response.headers.get('Set-Cookie')).toBeNull();
  const credentials = (await response.json()) as { accessToken: string; refreshToken: string };
  expect(credentials.accessToken).toStartWith('rfna_');
  const headers = { Authorization: `Bearer ${credentials.accessToken}`, Cookie: cookie };
  expect((await app.request('/api/bootstrap', { headers })).status).toBe(200);
  expect((await app.request('/api/admin/users', { headers })).status).toBe(403);
  expect(
    (
      await app.request('/api/bootstrap', {
        headers: { ...headers, Authorization: 'Bearer rfna_' + '0'.repeat(64) },
      })
    ).status,
  ).toBe(401);
  const reportHeaders = {
    Authorization: headers.Authorization,
    Origin: 'capacitor://localhost',
    'Content-Type': 'application/json',
  };
  expect((await app.request('/api/vocab-test-reports', { headers: reportHeaders })).status).toBe(
    200,
  );
  const uid = (
    (await (await app.request('/api/bootstrap', { headers })).json()) as { user: string }
  ).user;
  expect(
    (
      await app.request('/api/vocab-test-reports', {
        method: 'POST',
        headers: reportHeaders,
        body: JSON.stringify({
          expectedUserId: uid,
          snapshot: {
            attemptId: crypto.randomUUID(),
            takenAt: new Date().toISOString(),
            locale: 'en',
            estimate: 4000,
            margin: 500,
            low: 3500,
            high: 4500,
            capped: false,
            level: 'B2',
            bookSlugs: [],
          },
        }),
      })
    ).status,
  ).toBe(201);
  expect(
    (
      await app.request('/api/product-analytics', {
        method: 'POST',
        headers: reportHeaders,
        body: JSON.stringify({
          data: { event: 'reading_started', lessonId: 'native-lesson' },
          key: 'native-event-1',
        }),
      })
    ).status,
  ).toBe(204);
  expect(recordedUser).toBe(uid);
  database.exec('DELETE FROM session');
  expect((await app.request('/api/bootstrap', { headers })).status).toBe(401);
});
