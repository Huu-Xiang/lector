import { config } from './config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createMiddleware } from 'hono/factory';
import { nativeSessions, type NativeSessions } from './native-sessions';

export function nativeMediaKey(): string {
  const key = process.env.NATIVE_MEDIA_SIGNING_KEY ?? '';
  if (key.length < 32 || key === process.env.BETTER_AUTH_SECRET)
    throw new Error('Native media key unavailable');
  return key;
}
function previousMediaKey(now: number): string | null {
  const key = process.env.NATIVE_MEDIA_PREVIOUS_SIGNING_KEY;
  const until = Number(process.env.NATIVE_MEDIA_PREVIOUS_KEY_UNTIL);
  return key &&
    key.length >= 32 &&
    key !== process.env.BETTER_AUTH_SECRET &&
    Number.isFinite(until) &&
    until > now &&
    until <= now + 60_000
    ? key
    : null;
}
export function assertNativeMediaBootable() {
  if (process.env.NATIVE_MEDIA_ENABLED !== '1') return;
  nativeMediaKey();
  const previous = process.env.NATIVE_MEDIA_PREVIOUS_SIGNING_KEY;
  const until = Number(process.env.NATIVE_MEDIA_PREVIOUS_KEY_UNTIL);
  if (
    previous &&
    (previous.length < 32 ||
      previous === process.env.BETTER_AUTH_SECRET ||
      !Number.isFinite(until) ||
      until > Date.now() + 60_000)
  )
    throw new Error('Invalid native media overlap');
}
export interface MediaTicket {
  family: string;
  user: string;
  lesson: string;
  language: string;
  exp: number;
  purpose: 'audio-read';
}
export function signMediaTicket(ticket: MediaTicket, key = nativeMediaKey()): string {
  const payload = Buffer.from(JSON.stringify(ticket)).toString('base64url');
  return payload + '.' + createHmac('sha256', key).update(payload).digest('base64url');
}
export function verifyMediaTicket(
  raw: string,
  devices: NativeSessions,
  now = Date.now(),
  key = nativeMediaKey(),
): MediaTicket | null {
  if (raw.length > 2048) return null;
  const parts = raw.split('.');
  if (parts.length !== 2) return null;
  const given = Buffer.from(parts[1], 'base64url');
  const keys = [key, previousMediaKey(now)].filter((value): value is string => Boolean(value));
  if (
    !keys.some((value) => {
      const signature = createHmac('sha256', value).update(parts[0]).digest();
      return given.length === signature.length && timingSafeEqual(given, signature);
    })
  )
    return null;
  try {
    const ticket = JSON.parse(Buffer.from(parts[0], 'base64url').toString()) as MediaTicket;
    if (
      ticket.purpose !== 'audio-read' ||
      !Number.isSafeInteger(ticket.exp) ||
      ticket.exp <= now ||
      ticket.exp > now + 60_000 ||
      typeof ticket.lesson !== 'string' ||
      typeof ticket.language !== 'string' ||
      typeof ticket.family !== 'string'
    )
      return null;
    const family = devices.active(ticket.family);
    return family?.userId === ticket.user ? ticket : null;
  } catch {
    return null;
  }
}

declare module 'hono' {
  interface ContextVariableMap {
    mediaTicket?: MediaTicket;
  }
}
export const makeNativeMediaIdentity = (
  devices: () => NativeSessions = nativeSessions,
  enabled = config.authRequired &&
    process.env.READFOX_NATIVE_AUTH === '1' &&
    process.env.NATIVE_MEDIA_ENABLED === '1',
) =>
  createMiddleware(async (c, next) => {
    if (c.req.path !== '/api/native-media/audio' || !['GET', 'HEAD'].includes(c.req.method))
      return next();
    c.header('Cache-Control', 'private, no-store');
    c.header('Referrer-Policy', 'no-referrer');
    if (!enabled) return c.json({ error: 'Native media unavailable' }, 404);
    let ticket: MediaTicket | null = null;
    try {
      if (!c.req.header('authorization') && c.req.queries('ticket')?.length === 1)
        ticket = verifyMediaTicket(c.req.query('ticket') ?? '', devices());
    } catch {
      /* Missing configuration fails closed. */
    }
    if (!ticket) return c.json({ error: 'Invalid media capability' }, 401);
    c.set('authKind', 'media');
    c.set('userId', ticket.user);
    c.set('nativeFamilyId', ticket.family);
    c.set('mediaTicket', ticket);
    return next();
  });
