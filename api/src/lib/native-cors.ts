import { cors } from 'hono/cors';
import type { MiddlewareHandler } from 'hono';
import { NATIVE_ORIGIN } from './native-sessions';

export function nativeCors(webOrigins: string[]): MiddlewareHandler {
  const origins = new Set([...webOrigins, NATIVE_ORIGIN]);
  if (process.env.NODE_ENV !== 'production' && process.env.NATIVE_LEGACY_IONIC === '1')
    origins.add('ionic://localhost');
  const middleware = cors({
    origin: (origin) => (origins.has(origin) ? origin : undefined),
    credentials: true,
    allowMethods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: [
      'Authorization',
      'Content-Type',
      'Range',
      'x-readfox-auth-challenge',
      'x-readfox-auth-code',
      'x-readfox-auth-verifier',
      'x-readfox-auth-transport',
      'x-readfox-engaged',
      'sentry-trace',
      'baggage',
    ],
    exposeHeaders: [
      'Content-Range',
      'Accept-Ranges',
      'Retry-After',
      'X-Readfox-Access-Expired',
      'X-Readfox-Session-Rejected',
    ],
  });
  return async (c, next) => {
    const origin = c.req.header('origin') ?? '';
    if (c.req.path === '/api/extract-url/clip' && /^chrome-extension:\/\/[a-p]{32}$/.test(origin)) {
      return cors({
        origin,
        credentials: true,
        allowMethods: ['POST', 'OPTIONS'],
        allowHeaders: ['Content-Type', 'Authorization', 'X-Readfox-Clipper'],
      })(c, next);
    }
    if (!origins.has(origin)) {
      if (c.req.method === 'OPTIONS') {
        c.header('Vary', 'Origin');
        return c.body(null, 204);
      }
      await next();
      c.header('Vary', 'Origin', { append: true });
      return;
    }
    return middleware(c, next);
  };
}
