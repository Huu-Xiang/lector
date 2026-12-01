import type { Database } from 'bun:sqlite';
import { Hono } from 'hono';
import { db } from '../db';
import { config } from '../lib/config';
import { resolveLanguage } from '../lib/active-language';
import { signMediaTicket } from '../lib/native-media';
import { serveLessonAudio } from '../lib/lesson-audio';
export function makeNativeMediaRoutes(
  enabled = config.authRequired &&
    process.env.READFOX_NATIVE_AUTH === '1' &&
    process.env.NATIVE_MEDIA_ENABLED === '1',
  database: Database = db,
) {
  const app = new Hono();
  app.post('/ticket', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!enabled || c.get('authKind') !== 'native')
      return c.json({ error: 'Device credential required' }, 401);
    const body = await c.req.json();
    if (
      typeof body.lessonId !== 'string' ||
      body.lessonId.length > 200 ||
      typeof body.language !== 'string'
    )
      return c.json({ error: 'Invalid media request' }, 400);
    const user = c.get('userId');
    const language = resolveLanguage(body.language, user);
    const lesson = database
      .prepare('SELECT audioPath FROM lessons WHERE id = ? AND userId = ? AND language = ?')
      .get(body.lessonId, user, language) as { audioPath: string | null } | null;
    if (!lesson?.audioPath) return c.notFound();
    const expiresAt = Date.now() + 60_000;
    try {
      const ticket = signMediaTicket({
        family: c.get('nativeFamilyId')!,
        user,
        lesson: body.lessonId,
        language,
        exp: expiresAt,
        purpose: 'audio-read',
      });
      return c.json({ path: `/api/native-media/audio?ticket=${ticket}`, expiresAt });
    } catch {
      return c.json({ error: 'Native media unavailable' }, 503);
    }
  });
  app.on(['GET', 'HEAD'], '/audio', (c) => {
    const ticket = c.get('mediaTicket');
    if (!ticket || c.get('authKind') !== 'media')
      return c.json({ error: 'Invalid media capability' }, 401);
    return serveLessonAudio(c, ticket.user, ticket.lesson, ticket.language, database);
  });
  return app;
}
export default makeNativeMediaRoutes();
