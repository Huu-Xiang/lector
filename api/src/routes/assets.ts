import { Hono } from 'hono';
import { db } from '../db';
import { getCurrentUserId } from '../lib/user';
import { validateImage } from '../lib/image-validation';

export function makeAssetsRoutes(getUserId = getCurrentUserId): Hono {
  const app = new Hono();

  app.get('/:id', (c) => {
    const userId = getUserId(c);
    const row = db
      .prepare('SELECT mimeType, data FROM image_assets WHERE userId = ? AND id = ?')
      .get(userId, c.req.param('id')) as { mimeType: string; data: Uint8Array } | undefined;
    if (!row) return c.notFound();
    const data = Buffer.from(row.data);
    try {
      validateImage(row.mimeType, data);
    } catch {
      return c.notFound();
    }
    c.header('Content-Type', row.mimeType);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header(
      'Cache-Control',
      c.get('authKind') === 'native' ? 'private, no-store' : 'private, max-age=300',
    );
    c.header(
      'Vary',
      [
        ...new Set([
          ...(c.res.headers.get('Vary') ?? '')
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean),
          'Origin',
          'Cookie',
          'Authorization',
        ]),
      ].join(', '),
    );
    if (row.mimeType === 'image/svg+xml')
      c.header('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'");
    return c.body(new Uint8Array(data));
  });

  return app;
}

export default makeAssetsRoutes();
