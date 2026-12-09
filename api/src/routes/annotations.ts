import { randomUUID } from 'crypto';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { db } from '../db';
import { normalizedAnnotationText, verifiedPublicBookKey } from '../lib/annotation-public-book';
import { readPublicProfile } from '../lib/leaderboard';
import { InMemorySearchBurstLimiter } from '../lib/rate-limit';
import { getCurrentUserId } from '../lib/user';

const colors = new Set(['amber', 'sage', 'sky']);
const limiter = new InMemorySearchBurstLimiter({ userPerWindow: 60 });
type Annotation = {
  id: string;
  userId: string;
  collectionId: string;
  lessonId: string;
  publicBookKey: string | null;
  blockIndex: number;
  startWord: number;
  endWord: number;
  quoteText: string;
  note: string;
  color: string;
  isPublic: number;
  hidden: number;
  createdAt: string;
  updatedAt: string;
};

function ownedLesson(userId: string, collectionId: string, lessonId: string): boolean {
  return !!db
    .prepare(
      `SELECT 1 FROM lessons l JOIN collections c
    ON c.id = l.collectionId AND c.userId = l.userId AND c.language = l.language
    WHERE l.userId = ? AND l.collectionId = ? AND l.id = ?`,
    )
    .get(userId, collectionId, lessonId);
}

function ownAnnotation(userId: string, id: string): Annotation | undefined {
  return db
    .prepare('SELECT * FROM reader_annotations WHERE userId = ? AND id = ?')
    .get(userId, id) as Annotation | undefined;
}

async function jsonObject(c: Context): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = await c.req.json();
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function makeAnnotationRoutes(getUserId: (c: Context) => string = getCurrentUserId) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  app.use(
    '*',
    bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: 'Request too large' }, 413) }),
  );

  app.get('/', (c) => {
    const userId = getUserId(c);
    const collectionId = c.req.query('collectionId');
    const lessonId = c.req.query('lessonId');
    if (!collectionId || (lessonId !== undefined && !lessonId))
      return c.json({ error: 'collectionId is required' }, 400);
    const items = lessonId
      ? db
          .prepare(
            'SELECT * FROM reader_annotations WHERE userId = ? AND collectionId = ? AND lessonId = ? ORDER BY blockIndex, startWord, createdAt DESC',
          )
          .all(userId, collectionId, lessonId)
      : db
          .prepare(
            'SELECT * FROM reader_annotations WHERE userId = ? AND collectionId = ? ORDER BY createdAt DESC, blockIndex, startWord',
          )
          .all(userId, collectionId);
    return c.json({
      items,
      ...(lessonId
        ? { canSharePublic: !!verifiedPublicBookKey(db, userId, collectionId, lessonId) }
        : {}),
    });
  });

  app.get('/public', (c) => {
    const userId = getUserId(c);
    const collectionId = c.req.query('collectionId');
    const lessonId = c.req.query('lessonId');
    if (!collectionId || !lessonId)
      return c.json({ error: 'collectionId and lessonId are required' }, 400);
    const key = verifiedPublicBookKey(db, userId, collectionId, lessonId);
    if (!key) return c.json({ items: [] });
    const source = db
      .prepare('SELECT textContent FROM lessons WHERE userId = ? AND id = ?')
      .get(userId, lessonId) as { textContent: string };
    const rows = db
      .prepare(
        `SELECT a.*, l.textContent AS authorText FROM reader_annotations a
      JOIN lessons l ON l.userId = a.userId AND l.id = a.lessonId AND l.collectionId = a.collectionId
      JOIN collections c ON c.userId = l.userId AND c.id = l.collectionId AND c.language = l.language
      WHERE a.publicBookKey = ? AND a.isPublic = 1 AND a.hidden = 0
      AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE b.blockerUserId = ? AND b.blockedUserId = a.userId)
      ORDER BY a.blockIndex, a.createdAt DESC`,
      )
      .all(key, userId) as Array<Annotation & { authorText: string }>;
    return c.json({
      items: rows
        .filter(
          (row) =>
            normalizedAnnotationText(row.authorText) ===
            normalizedAnnotationText(source.textContent),
        )
        .map((row) => ({
          id: row.id,
          userId: row.userId,
          blockIndex: row.blockIndex,
          startWord: row.startWord,
          endWord: row.endWord,
          quoteText: row.quoteText,
          note: row.note,
          color: row.color,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
          author: `Reader Fox #${readPublicProfile(row.userId).aliasNumber}`,
          isMine: row.userId === userId,
        })),
    });
  });

  app.post('/', async (c) => {
    const userId = getUserId(c);
    if (!limiter.tryConsume(userId)) return c.json({ error: 'Rate limit exceeded' }, 429);
    const body = await jsonObject(c);
    if (
      !body ||
      typeof body.collectionId !== 'string' ||
      !body.collectionId ||
      typeof body.lessonId !== 'string' ||
      !body.lessonId ||
      typeof body.quoteText !== 'string' ||
      !body.quoteText.trim() ||
      body.quoteText.length > 500 ||
      (body.note !== undefined && (typeof body.note !== 'string' || body.note.length > 2000)) ||
      (body.color !== undefined && (typeof body.color !== 'string' || !colors.has(body.color))) ||
      (body.isPublic !== undefined && typeof body.isPublic !== 'boolean') ||
      ![body.blockIndex, body.startWord, body.endWord].every(
        (n) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0,
      ) ||
      (body.endWord as number) < (body.startWord as number)
    )
      return c.json({ error: 'Invalid annotation' }, 400);
    if (!ownedLesson(userId, body.collectionId, body.lessonId))
      return c.json({ error: 'Lesson not found' }, 404);
    const key = body.isPublic
      ? verifiedPublicBookKey(db, userId, body.collectionId, body.lessonId, body.quoteText)
      : null;
    if (body.isPublic && !key)
      return c.json(
        { error: 'Public sharing requires an unmodified built-in book and matching quote' },
        400,
      );
    const id = randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO reader_annotations (id,userId,collectionId,lessonId,publicBookKey,blockIndex,startWord,endWord,quoteText,note,color,isPublic,createdAt,updatedAt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      userId,
      body.collectionId,
      body.lessonId,
      key,
      body.blockIndex as number,
      body.startWord as number,
      body.endWord as number,
      body.quoteText,
      (body.note as string | undefined) ?? '',
      (body.color as string | undefined) ?? 'amber',
      body.isPublic ? 1 : 0,
      now,
      now,
    );
    return c.json(ownAnnotation(userId, id), 201);
  });

  app.post('/block/:targetUserId', (c) => {
    const userId = getUserId(c);
    const target = c.req.param('targetUserId');
    if (!target || target === userId) return c.json({ error: 'Cannot block this user' }, 400);
    if (!limiter.tryConsume(userId)) return c.json({ error: 'Rate limit exceeded' }, 429);
    const exists = db
      .prepare('SELECT 1 FROM reader_annotations WHERE userId = ? AND isPublic = 1 AND hidden = 0')
      .get(target);
    if (!exists) return c.json({ error: 'User not found' }, 404);
    db.prepare('INSERT OR IGNORE INTO user_blocks VALUES (?, ?, ?)').run(
      userId,
      target,
      new Date().toISOString(),
    );
    return c.json({ ok: true });
  });
  app.delete('/block/:targetUserId', (c) => {
    db.prepare('DELETE FROM user_blocks WHERE blockerUserId = ? AND blockedUserId = ?').run(
      getUserId(c),
      c.req.param('targetUserId'),
    );
    return c.json({ ok: true });
  });
  app.post('/:id/report', async (c) => {
    const userId = getUserId(c);
    if (!limiter.tryConsume(userId)) return c.json({ error: 'Rate limit exceeded' }, 429);
    const body = await jsonObject(c);
    if (!body || typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 500)
      return c.json({ error: 'Invalid reason' }, 400);
    const annotation = db
      .prepare('SELECT 1 FROM reader_annotations WHERE id = ? AND isPublic = 1 AND hidden = 0')
      .get(c.req.param('id'));
    if (!annotation) return c.json({ error: 'Annotation not found' }, 404);
    db.prepare('INSERT INTO annotation_reports VALUES (?, ?, ?, ?, ?)').run(
      randomUUID(),
      c.req.param('id'),
      userId,
      body.reason.trim(),
      new Date().toISOString(),
    );
    return c.json({ ok: true }, 201);
  });
  app.patch('/:id', async (c) => {
    const userId = getUserId(c);
    const row = ownAnnotation(userId, c.req.param('id'));
    if (!row) return c.json({ error: 'Annotation not found' }, 404);
    if (!limiter.tryConsume(userId)) return c.json({ error: 'Rate limit exceeded' }, 429);
    const body = await jsonObject(c);
    if (
      !body ||
      Object.keys(body).length === 0 ||
      Object.keys(body).some((key) => !['note', 'color', 'isPublic'].includes(key)) ||
      (body.note !== undefined && (typeof body.note !== 'string' || body.note.length > 2000)) ||
      (body.color !== undefined && (typeof body.color !== 'string' || !colors.has(body.color))) ||
      (body.isPublic !== undefined && typeof body.isPublic !== 'boolean')
    )
      return c.json({ error: 'Invalid update' }, 400);
    const requestedPublic =
      body.isPublic === undefined ? !!row.isPublic : (body.isPublic as boolean);
    const key = requestedPublic
      ? verifiedPublicBookKey(db, userId, row.collectionId, row.lessonId, row.quoteText)
      : null;
    if (body.isPublic === true && !key)
      return c.json(
        { error: 'Public sharing requires an unmodified built-in book and matching quote' },
        400,
      );
    db.prepare(
      'UPDATE reader_annotations SET note = ?, color = ?, isPublic = ?, publicBookKey = ?, updatedAt = ? WHERE id = ? AND userId = ?',
    ).run(
      (body.note as string | undefined) ?? row.note,
      (body.color as string | undefined) ?? row.color,
      key ? 1 : 0,
      key,
      new Date().toISOString(),
      row.id,
      userId,
    );
    return c.json(ownAnnotation(userId, row.id));
  });
  app.delete('/:id', (c) => {
    const userId = getUserId(c);
    const id = c.req.param('id');
    if (!ownAnnotation(userId, id)) return c.json({ error: 'Annotation not found' }, 404);
    db.transaction(() => {
      db.prepare('DELETE FROM annotation_reports WHERE annotationId = ?').run(id);
      db.prepare('DELETE FROM reader_annotations WHERE id = ? AND userId = ?').run(id, userId);
    })();
    return c.json({ ok: true });
  });
  return app;
}

export default makeAnnotationRoutes();
