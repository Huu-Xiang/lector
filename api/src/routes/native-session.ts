import type { Database } from 'bun:sqlite';
import { bodyLimit } from 'hono/body-limit';
import { Hono } from 'hono';
import { db } from '../db';
import { config } from '../lib/config';
import {
  nativeSessions,
  NATIVE_ORIGIN,
  NATIVE_TRANSPORT,
  type NativeSessions,
} from '../lib/native-sessions';
import { allowNativeProof } from '../lib/native-rate-limit';

export function makeNativeSessionRoutes(
  devices: () => NativeSessions = nativeSessions,
  enabled = config.authRequired && process.env.READFOX_NATIVE_AUTH === '1',
  database: Database = db,
) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (!enabled) return c.json({ error: 'Unavailable' }, 404);
    return next();
  });
  app.use(
    '*',
    bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: 'Invalid device proof' }, 413) }),
  );
  app.get('/', (c) => {
    if (c.get('authKind') !== 'native') return c.json({ error: 'Device credential required' }, 401);
    const user = database
      .prepare(
        'SELECT id,name,email,emailVerified,twoFactorEnabled,createdAt FROM user WHERE id = ?',
      )
      .get(c.get('userId')) as {
      id: string;
      name: string;
      email: string;
      emailVerified: number;
      twoFactorEnabled: number;
    } | null;
    if (!user) return c.json({ error: 'Invalid device credential' }, 401);
    return c.json({
      user: {
        ...user,
        emailVerified: Boolean(user.emailVerified),
        twoFactorEnabled: Boolean(user.twoFactorEnabled),
      },
      session: { id: c.get('nativeFamilyId'), userId: user.id },
    });
  });
  for (const action of ['refresh', 'revoke'] as const) {
    app.post(`/${action}`, async (c) => {
      if (
        c.req.header('origin') !== NATIVE_ORIGIN ||
        c.req.header('x-readfox-auth-transport') !== NATIVE_TRANSPORT ||
        c.req.header('authorization')
      )
        return c.json({ error: 'Invalid device proof' }, 401);
      let token: unknown;
      try {
        token = (JSON.parse(await c.req.text()) as { refreshToken?: unknown }).refreshToken;
      } catch {
        return c.json({ error: 'Invalid device proof' }, 401);
      }
      if (typeof token !== 'string' || !/^rfnr_[a-f0-9]{64}$/.test(token))
        return c.json({ error: 'Invalid device proof' }, 401);
      if (
        !allowNativeProof(`proof:${c.req.header('x-real-ip') ?? 'unknown'}`, 120) ||
        !allowNativeProof(`family:${devices().refreshFamily(token) ?? token}`, 30)
      )
        return c.json({ error: 'Try again later' }, 429);
      if (action === 'revoke') {
        devices().revoke(token);
        return c.json({ ok: true });
      }
      const credentials = devices().refresh(token);
      if (!credentials) return c.json({ error: 'Invalid device proof' }, 401);
      return c.json(credentials);
    });
  }
  return app;
}
export default makeNativeSessionRoutes();
