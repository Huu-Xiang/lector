import type { Database } from 'bun:sqlite';
import { NativeSessions, NATIVE_ORIGIN, NATIVE_TRANSPORT } from './native-sessions';
import { allowNativeProof } from './native-rate-limit';
import { createHash, randomBytes } from 'node:crypto';
import { createAuthEndpoint, sessionMiddleware } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { isSuspended } from './account-flags';

const encoded = /^[a-f0-9]{64}$/;
const lifetimeMs = 60_000;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const verificationId = (challenge: string, code: string) =>
  `native-auth:${hash(`${challenge}:${code}`)}`;

export function nativeAuthHandoff(database: Database, issuer: string) {
  return {
    id: 'native-auth-handoff',
    endpoints: {
      finishNativeAuth: createAuthEndpoint(
        '/native-auth/finish',
        { method: 'POST', use: [sessionMiddleware] },
        async (ctx) => {
          if (ctx.request?.headers.get('origin') !== new URL(ctx.context.baseURL).origin) {
            throw ctx.error('FORBIDDEN');
          }
          const transport = ctx.request?.headers.get('x-readfox-auth-transport') ?? 'cookie';
          if (transport !== 'cookie' && transport !== NATIVE_TRANSPORT)
            throw ctx.error('BAD_REQUEST');
          if (transport === NATIVE_TRANSPORT && process.env.READFOX_NATIVE_AUTH !== '1') {
            throw ctx.error('FORBIDDEN');
          }
          if (
            !allowNativeProof(
              `finish-ip:${ctx.request?.headers.get('x-real-ip') ?? 'unknown'}`,
              60,
            ) ||
            !allowNativeProof(`finish:${ctx.context.session.user.id}`)
          )
            throw ctx.error('TOO_MANY_REQUESTS');
          const challenge = ctx.request?.headers.get('x-readfox-auth-challenge') ?? '';
          if (!encoded.test(challenge)) throw ctx.error('BAD_REQUEST');
          if (isSuspended(ctx.context.session.user.id)) throw ctx.error('FORBIDDEN');
          const code = randomBytes(32).toString('hex');
          await ctx.context.internalAdapter.createVerificationValue({
            identifier: verificationId(challenge, code),
            value: JSON.stringify({
              token: ctx.context.session.session.token,
              transport,
              issuer,
              audience: 'readfox-ios',
            }),
            expiresAt: new Date(Date.now() + lifetimeMs),
          });
          ctx.setHeader('Cache-Control', 'no-store');
          return ctx.json({ code });
        },
      ),
      redeemNativeAuth: createAuthEndpoint(
        '/native-auth/redeem',
        { method: 'POST' },
        async (ctx) => {
          const request = ctx.request;
          const transport = request?.headers.get('x-readfox-auth-transport') ?? 'cookie';
          const native = transport === NATIVE_TRANSPORT;
          if (native && process.env.READFOX_NATIVE_AUTH !== '1') throw ctx.error('FORBIDDEN');
          if (
            !request ||
            (transport !== 'cookie' && !native) ||
            request.headers.get('origin') !== (native ? NATIVE_ORIGIN : issuer)
          ) {
            throw ctx.error('FORBIDDEN');
          }
          if (!allowNativeProof(`redeem:${request.headers.get('x-real-ip') ?? 'unknown'}`, 60))
            throw ctx.error('TOO_MANY_REQUESTS');
          ctx.setHeader('Cache-Control', 'no-store');
          const code = request.headers.get('x-readfox-auth-code') ?? '';
          const verifier = request.headers.get('x-readfox-auth-verifier') ?? '';
          if (!encoded.test(code) || !encoded.test(verifier)) throw ctx.error('BAD_REQUEST');

          const record = await ctx.context.internalAdapter.consumeVerificationValue(
            verificationId(hash(verifier), code),
          );
          if (!record || record.expiresAt <= new Date()) throw ctx.error('UNAUTHORIZED');
          let value: { token: string; transport: string; issuer: string; audience: string };
          try {
            value = JSON.parse(record.value);
          } catch {
            throw ctx.error('UNAUTHORIZED');
          }
          if (
            value.transport !== transport ||
            value.issuer !== issuer ||
            value.audience !== 'readfox-ios'
          )
            throw ctx.error('UNAUTHORIZED');
          const session = await ctx.context.internalAdapter.findSession(value.token);
          if (!session || session.session.expiresAt <= new Date()) throw ctx.error('UNAUTHORIZED');
          if (isSuspended(session.user.id)) throw ctx.error('FORBIDDEN');
          if (native)
            return ctx.json(
              new NativeSessions(database, issuer).issue(session.user.id, session.session.id),
            );
          await setSessionCookie(ctx, session);
          return ctx.json({ ok: true });
        },
      ),
    },
  };
}
