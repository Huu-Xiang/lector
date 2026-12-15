import { validatePhotoSourceMeta } from '../lib/photo-assets';
import { imagesStorageBytes, insertImages, prepareLessonContent } from '../lib/image-assets';
import type { SQLQueryBindings } from 'bun:sqlite';
import { Hono } from 'hono';
import { db, CollectionRow, LessonRow } from '../db';
import { packForLanguage, resolveLanguage } from '../lib/active-language';
import { getCurrentUserId } from '../lib/user';
import { randomUUID } from 'crypto';
import { countWords } from '../lib/html-to-markdown';
import { segmentWordsFor } from '../lib/segment-words';
import { normalizeText } from '../lib/languages';
import { entitlements, planLimitResponse } from '../lib/entitlements';
import {
  aggregateGrowthCheck,
  collectionMetadataBytes,
  growingRowCheck,
  lessonTextBytes,
  validatePersistedId,
} from '../lib/storage-limits';
import { validateOptionalLanguage, validateOwnedReference } from '../lib/persisted-input';
import { deleteAudioFile } from '../lib/audio-files';
import { EXCERPT_SOURCE_CHARS, lessonExcerpt, librarySectionNumber } from '../lib/lesson-excerpt';
import { librarySectionCandidates, withLibraryCover } from '../lib/library-content';

import { audiobookEndpoint, kickAudiobookWorker, type AudiobookJob } from '../lib/audiobook-worker';

const app = new Hono();

function audiobookCollection(id: string, userId: string) {
  return db
    .query('SELECT id, language FROM collections WHERE id = ? AND userId = ?')
    .get(id, userId) as { id: string; language: string } | null;
}
function audiobookInfo(userId: string, collectionId: string) {
  const job = db
    .query(
      'SELECT * FROM audiobook_jobs WHERE userId = ? AND collectionId = ? ORDER BY updatedAt DESC, rowid DESC LIMIT 1',
    )
    .get(userId, collectionId) as AudiobookJob | null;
  const isVip = entitlements.resolveEntitlements(userId).plan !== 'free';
  const queuePosition =
    job?.status === 'queued'
      ? (
          db
            .query(
              "SELECT COUNT(*) AS n FROM audiobook_jobs WHERE tier = ? AND status = 'queued' AND (createdAt < ? OR (createdAt = ? AND rowid <= (SELECT rowid FROM audiobook_jobs WHERE id = ?)))",
            )
            .get(job.tier, job.createdAt, job.createdAt, job.id) as { n: number }
        ).n
      : null;
  const readyChapters = (
    db
      .query(
        'SELECT COUNT(*) AS n FROM lessons WHERE userId = ? AND collectionId = ? AND audioPath IS NOT NULL',
      )
      .get(userId, collectionId) as { n: number }
  ).n;
  return {
    job,
    queuePosition,
    isVip,
    vipFastLaneAvailable: Boolean(process.env.VIP_TTS_URL?.trim()),
    readyChapters,
  };
}
app.get('/:id/audiobook', (c) => {
  const userId = getCurrentUserId(c);
  const id = c.req.param('id');
  if (!audiobookCollection(id, userId)) return c.json({ error: 'Collection not found' }, 404);
  return c.json(audiobookInfo(userId, id));
});
app.post('/:id/audiobook', async (c) => {
  const userId = getCurrentUserId(c);
  const id = c.req.param('id');
  const collection = audiobookCollection(id, userId);
  if (!collection || id.startsWith(`library-${collection.language}-`))
    return c.json({ error: 'Collection not found' }, 404);
  const body = await c.req.json().catch(() => null);
  if (
    !body ||
    typeof body !== 'object' ||
    (body.voiceGender !== undefined && body.voiceGender !== 'female' && body.voiceGender !== 'male')
  )
    return c.json({ error: 'Invalid voice gender' }, 400);
  const tier = entitlements.resolveEntitlements(userId).plan !== 'free' ? 'vip' : 'free';
  const result = db.transaction(() => {
    const existing = db
      .query(
        "SELECT * FROM audiobook_jobs WHERE userId = ? AND collectionId = ? AND status IN ('queued', 'processing') ORDER BY createdAt DESC LIMIT 1",
      )
      .get(userId, id) as AudiobookJob | null;
    if (existing) return 'existing';
    if (!audiobookEndpoint(tier)) return 'unavailable';
    if (
      tier === 'free' &&
      db
        .query(
          "SELECT id FROM audiobook_jobs WHERE userId = ? AND collectionId != ? AND status IN ('queued', 'processing') LIMIT 1",
        )
        .get(userId, id)
    )
      return 'limit';
    const count = (
      db
        .query(
          'SELECT COUNT(*) AS n FROM lessons WHERE userId = ? AND collectionId = ? AND language = ?',
        )
        .get(userId, id, collection.language) as { n: number }
    ).n;
    const now = new Date().toISOString();
    db.query(
      "INSERT INTO audiobook_jobs (id,userId,collectionId,language,tier,voiceGender,status,totalChapters,createdAt,updatedAt) VALUES (?,?,?,?,?,?,'queued',?,?,?)",
    ).run(
      randomUUID(),
      userId,
      id,
      collection.language,
      tier,
      body.voiceGender ?? 'female',
      count,
      now,
      now,
    );
    return 'created';
  })();
  if (result === 'unavailable') return c.json({ error: 'TTS service unavailable' }, 503);
  if (result === 'limit')
    return c.json(
      { error: 'Only one free audiobook job can run at a time', code: 'FREE_AUDIOBOOK_LIMIT' },
      409,
    );
  const info = audiobookInfo(userId, id);
  if (result === 'created') {
    kickAudiobookWorker();
    return c.json(info, 201);
  }
  return c.json(info, 200);
});
app.delete('/:id/audiobook', (c) => {
  const userId = getCurrentUserId(c);
  const id = c.req.param('id');
  if (!audiobookCollection(id, userId)) return c.json({ error: 'Collection not found' }, 404);
  db.query(
    "UPDATE audiobook_jobs SET status = 'cancelled', currentLessonId = NULL, updatedAt = ? WHERE userId = ? AND collectionId = ? AND status IN ('queued', 'processing')",
  ).run(new Date().toISOString(), userId, id);
  return c.json({ ok: true, job: audiobookInfo(userId, id).job });
});

// GET /api/collections
app.get('/', (c) => {
  const userId = getCurrentUserId(c);
  const lang = resolveLanguage(c.req.query('language'), userId);

  const collections = db
    .prepare(
      `
    SELECT c.*, g.name as groupName, COUNT(l.id) as lessonCount,
      COALESCE(AVG(l.progress_percentComplete), 0) as avgProgress,
      CASE WHEN COUNT(l.id) = 1 THEN MIN(l.id) END as onlyLessonId
    FROM collections c
    LEFT JOIN collection_groups g ON g.id = c.groupId AND g.userId = c.userId
    LEFT JOIN lessons l ON l.collectionId = c.id AND l.language = c.language AND l.userId = c.userId
    WHERE c.userId = ? AND c.language = ?
    GROUP BY c.id
    ORDER BY c.sortOrder ASC, c.lastReadAt DESC
  `,
    )
    .all(userId, lang) as (CollectionRow & {
    groupName: string | null;
    lessonCount: number;
    avgProgress: number;
    onlyLessonId: string | null;
  })[];

  return c.json(collections.map(withLibraryCover));
});

// POST /api/collections
app.post('/', async (c) => {
  const userId = getCurrentUserId(c);
  const body = await c.req.json();
  if (body.id !== undefined) {
    const idError = validatePersistedId(body.id);
    if (idError) return c.json({ error: idError }, 400);
  }
  const groupIdError = validateOwnedReference('collection_groups', body.groupId, userId, 'groupId');
  if (groupIdError) return c.json({ error: groupIdError }, 400);
  const languageError = validateOptionalLanguage(body.language);
  if (languageError) return c.json({ error: languageError }, 400);
  if (typeof body.title !== 'string') return c.json({ error: 'title must be a string' }, 400);
  if (body.author !== undefined && typeof body.author !== 'string') {
    return c.json({ error: 'author must be a string' }, 400);
  }
  if (body.coverUrl !== undefined && body.coverUrl !== null && typeof body.coverUrl !== 'string') {
    return c.json({ error: 'coverUrl must be a string or null' }, 400);
  }
  const id = body.id || randomUUID();
  const now = new Date().toISOString();
  const lang = resolveLanguage(body.language, userId);
  const title = body.title;
  const author = body.author || 'Unknown';
  const coverUrl = body.coverUrl || null;

  // Library size (#222): count + insert atomically so two concurrent creates
  // can't both slip past the cap — the check used to run before the
  // `await c.req.json()`, leaving a race window (#222 review).
  const verdict = entitlements.reserveCount(
    userId,
    [
      { metric: 'maxCollections' },
      ...growingRowCheck(
        'maxCollectionMetadataBytes',
        collectionMetadataBytes({ title, author, coverUrl }),
      ),
    ],
    () => {
      db.prepare(
        `
      INSERT INTO collections (id, title, author, coverUrl, groupId, language, createdAt, lastReadAt, userId)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
      ).run(id, title, author, coverUrl, body.groupId ?? null, lang, now, now, userId);
    },
  );
  if (!verdict.allowed) return planLimitResponse(c, verdict);

  return c.json({ id });
});

// PUT /api/collections/reorder
// Body: { ids: string[] } — collections (typically one group's worth) in their
// new order; sortOrder is set to the array index. Registered before /:id so
// "reorder" isn't captured as a collection id.
app.put('/reorder', async (c) => {
  const userId = getCurrentUserId(c);
  const body = await c.req.json();
  const ids = body.ids;

  if (!Array.isArray(ids) || ids.some((id: unknown) => typeof id !== 'string')) {
    return c.json({ error: 'ids must be an array of strings' }, 400);
  }

  const update = db.prepare('UPDATE collections SET sortOrder = ? WHERE id = ? AND userId = ?');
  db.transaction((orderedIds: string[]) => {
    orderedIds.forEach((id, index) => update.run(index, id, userId));
  })(ids);

  return c.json({ success: true });
});

// GET /api/collections/:id
// By-id routes scope to the active language (defense-in-depth): a stale
// cross-language id 404s rather than reading/mutating another language's row.
app.get('/:id', (c) => {
  const userId = getCurrentUserId(c);
  const id = c.req.param('id');
  const lang = resolveLanguage(c.req.query('language'), userId);
  const collection = db
    .prepare(
      `
    SELECT c.*, COUNT(l.id) as lessonCount,
      COALESCE(AVG(l.progress_percentComplete), 0) as avgProgress
    FROM collections c
    LEFT JOIN lessons l ON l.collectionId = c.id AND l.language = c.language AND l.userId = c.userId
    WHERE c.id = ? AND c.userId = ? AND c.language = ?
    GROUP BY c.id
  `,
    )
    .get(id, userId, lang) as
    | (CollectionRow & { lessonCount: number; avgProgress: number })
    | undefined;

  if (!collection) {
    return c.json({ error: 'Collection not found' }, 404);
  }

  return c.json(withLibraryCover(collection));
});

// PUT /api/collections/:id
app.put('/:id', async (c) => {
  const userId = getCurrentUserId(c);
  const id = c.req.param('id');
  const lang = resolveLanguage(c.req.query('language'), userId);
  const body = await c.req.json();
  const groupIdError = validateOwnedReference('collection_groups', body.groupId, userId, 'groupId');
  if (groupIdError) return c.json({ error: groupIdError }, 400);
  if (body.title !== undefined && typeof body.title !== 'string') {
    return c.json({ error: 'title must be a string' }, 400);
  }
  if (body.author !== undefined && typeof body.author !== 'string') {
    return c.json({ error: 'author must be a string' }, 400);
  }
  if (body.coverUrl !== undefined && body.coverUrl !== null && typeof body.coverUrl !== 'string') {
    return c.json({ error: 'coverUrl must be a string or null' }, 400);
  }
  const existing = db
    .prepare(
      'SELECT title, author, coverUrl FROM collections WHERE id = ? AND userId = ? AND language = ?',
    )
    .get(id, userId, lang) as
    | { title: string; author: string; coverUrl: string | null }
    | undefined;

  const updates: string[] = [];
  const values: SQLQueryBindings[] = [];

  if (body.title !== undefined) {
    updates.push('title = ?');
    values.push(body.title);
  }
  if (body.author !== undefined) {
    updates.push('author = ?');
    values.push(body.author);
  }
  if (body.coverUrl !== undefined) {
    updates.push('coverUrl = ?');
    values.push(body.coverUrl);
  }
  if (body.groupId !== undefined) {
    updates.push('groupId = ?');
    values.push(body.groupId);
  }

  // Only bump lastReadAt for content changes, not metadata-only ones like groupId.
  const isContentChange =
    body.title !== undefined || body.author !== undefined || body.coverUrl !== undefined;
  if (isContentChange) {
    updates.push('lastReadAt = ?');
    values.push(new Date().toISOString());
  }
  // Guard the empty-update case: a body with no recognized fields would otherwise
  // build `SET  WHERE …` (a syntax error). Matches the cloze PUT handler.
  if (updates.length > 0) {
    values.push(id);
    values.push(userId);
    values.push(lang);
    const checks = existing
      ? growingRowCheck(
          'maxCollectionMetadataBytes',
          collectionMetadataBytes({
            title: body.title !== undefined ? body.title : existing.title,
            author: body.author !== undefined ? body.author : existing.author,
            coverUrl: body.coverUrl !== undefined ? body.coverUrl : existing.coverUrl,
          }),
          collectionMetadataBytes(existing),
        )
      : [];
    const verdict = entitlements.reserveCount(userId, checks, () => {
      db.prepare(
        `UPDATE collections SET ${updates.join(', ')} WHERE id = ? AND userId = ? AND language = ?`,
      ).run(...values);
    });
    if (!verdict.allowed) return planLimitResponse(c, verdict);
  }

  return c.json({ success: true });
});

// DELETE /api/collections/:id
app.delete('/:id', (c) => {
  const userId = getCurrentUserId(c);
  const id = c.req.param('id');
  const lang = resolveLanguage(c.req.query('language'), userId);
  let audioPaths: string[] = [];
  db.transaction(() => {
    const owned = db
      .prepare('SELECT 1 FROM collections WHERE id = ? AND userId = ? AND language = ?')
      .get(id, userId, lang);
    if (!owned) return;

    // Audio-backed lessons (#185): collect files + cascade segments before the
    // lesson rows disappear. SQLite can't cascade files, and FK enforcement is
    // off app-wide, so both are manual here.
    audioPaths = (
      db
        .prepare(
          `SELECT audioPath FROM lessons
            WHERE collectionId = ? AND userId = ? AND language = ? AND audioPath IS NOT NULL`,
        )
        .all(id, userId, lang) as { audioPath: string }[]
    ).map((row) => row.audioPath);
    db.prepare(
      `DELETE FROM transcript_segments
        WHERE userId = ? AND lessonId IN (
          SELECT id FROM lessons WHERE collectionId = ? AND userId = ? AND language = ?
        )`,
    ).run(userId, id, userId, lang);

    // Vocabulary survives collection deletion. `bookId` is the legacy name
    // for its source lesson id, so clear pointers to every lesson being
    // removed. Also clear the collection id itself for pre-lessons backups
    // that can still carry the older relation.
    db.prepare(
      `UPDATE vocab
       SET bookId = NULL
       WHERE userId = ?
         AND (
           bookId = ?
           OR bookId IN (
             SELECT id FROM lessons
             WHERE collectionId = ? AND userId = ? AND language = ?
           )
         )`,
    ).run(userId, id, id, userId, lang);
    db.prepare('DELETE FROM audiobook_jobs WHERE collectionId = ? AND userId = ?').run(id, userId);
    db.prepare('DELETE FROM image_assets WHERE collectionId = ? AND userId = ?').run(id, userId);
    db.prepare('DELETE FROM lessons WHERE collectionId = ? AND userId = ? AND language = ?').run(
      id,
      userId,
      lang,
    );
    db.prepare('DELETE FROM collections WHERE id = ? AND userId = ? AND language = ?').run(
      id,
      userId,
      lang,
    );
  })();
  for (const audioPath of audioPaths) deleteAudioFile(audioPath);
  return c.json({ success: true });
});

// GET /api/collections/:id/lessons
app.get('/:id/lessons', (c) => {
  const userId = getCurrentUserId(c);
  const id = c.req.param('id');
  const lessons = db
    .prepare(
      `
    SELECT id, collectionId, title, sortOrder, progress_scrollPosition,
      progress_percentComplete, wordCount, createdAt, lastReadAt,
      audioDurationMs, transcriptionStatus, transcriptionError, (audioPath IS NOT NULL) AS hasAudio,
      substr(textContent, 1, ${EXCERPT_SOURCE_CHARS}) as opening
    FROM lessons
    WHERE collectionId = ? AND userId = ?
    ORDER BY sortOrder ASC
  `,
    )
    .all(id, userId) as (Omit<LessonRow, 'textContent'> & { opening: string | null })[];

  const sections = lessons.length > 0 ? librarySectionCandidates(id) : undefined;
  return c.json(
    lessons.map(({ opening, ...lesson }) => ({
      ...lesson,
      excerpt: lessonExcerpt(opening ?? ''),
      sectionNumber: librarySectionNumber(lesson.title, opening, sections?.get(lesson.id)),
    })),
  );
});

// POST /api/collections/:id/lessons
app.post('/:id/lessons', async (c) => {
  const userId = getCurrentUserId(c);
  const collectionId = c.req.param('id');
  const collectionIdError = validatePersistedId(collectionId);
  if (collectionIdError) return c.json({ error: `collectionId: ${collectionIdError}` }, 400);
  const body = await c.req.json();
  if (body.id !== undefined) {
    const idError = validatePersistedId(body.id);
    if (idError) return c.json({ error: idError }, 400);
  }
  if (body.title !== undefined && typeof body.title !== 'string') {
    return c.json({ error: 'title must be a string' }, 400);
  }
  if (body.textContent !== undefined && typeof body.textContent !== 'string') {
    return c.json({ error: 'textContent must be a string' }, 400);
  }
  let sourceMeta: string | null;
  try {
    sourceMeta = validatePhotoSourceMeta(body.sourceMeta, userId);
  } catch {
    return c.json({ error: 'Invalid or unowned photo source metadata' }, 400);
  }
  const id = body.id || randomUUID();
  const now = new Date().toISOString();

  const maxOrder = db
    .prepare(
      'SELECT COALESCE(MAX(sortOrder), -1) as maxOrder FROM lessons WHERE collectionId = ? AND userId = ?',
    )
    .get(collectionId, userId) as { maxOrder: number };
  const nextOrder = maxOrder.maxOrder + 1;
  if (!Number.isSafeInteger(nextOrder) || nextOrder < 0) {
    return c.json({ error: 'Lesson sort order exceeds the safe integer range' }, 409);
  }

  // A lesson inherits its parent collection's language so it matches the
  // l.language = c.language join in the library list; fall back to the active
  // language if the collection is somehow missing.
  const parent = db
    .prepare('SELECT language FROM collections WHERE id = ? AND userId = ?')
    .get(collectionId, userId) as { language: string } | undefined;
  if (!parent) return c.json({ error: 'Collection not found' }, 404);
  const language = parent.language;

  // Text ingress (#289): pasted lesson text gets NFC'd like every other
  // import path, so reader tokens match dictionary and vocab keys.
  const prepared = prepareLessonContent(body.textContent || '', {
    userId,
    collectionId,
    lessonId: id,
  });
  const textContent = prepared.markdown;
  const title = normalizeText(body.title || '');
  const contentBytes =
    lessonTextBytes(textContent, title) + (sourceMeta ? Buffer.byteLength(sourceMeta) : 0);

  // Library size (#222): count + insert atomically so concurrent lesson adds
  // can't both slip past the cap (#222 review).
  const verdict = entitlements.reserveCount(
    userId,
    [
      { metric: 'maxLessons' },
      ...growingRowCheck('maxLessonTextBytes', contentBytes),
      ...aggregateGrowthCheck(
        'maxLessonTextBytesTotal',
        contentBytes + imagesStorageBytes(prepared.images),
      ),
    ],
    () => {
      db.prepare(
        `
      INSERT INTO lessons (id, collectionId, title, sortOrder, textContent, wordCount, segmentWords, language, createdAt, lastReadAt, userId, sourceMeta)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
      ).run(
        id,
        collectionId,
        title,
        nextOrder,
        textContent,
        countWords(textContent, packForLanguage(language)),
        segmentWordsFor(textContent, packForLanguage(language)),
        language,
        now,
        now,
        userId,
        sourceMeta,
      );

      insertImages(userId, collectionId, id, prepared.images);

      db.prepare('UPDATE collections SET lastReadAt = ? WHERE id = ? AND userId = ?').run(
        now,
        collectionId,
        userId,
      );
    },
  );
  if (!verdict.allowed) return planLimitResponse(c, verdict);

  return c.json({ id });
});

// PUT /api/collections/:id/lessons/reorder
// Body: { ids: string[] } — the collection's lessons in their new order. Scoped
// to the collection so a stray id can't reorder another collection's lessons.
app.put('/:id/lessons/reorder', async (c) => {
  const userId = getCurrentUserId(c);
  const collectionId = c.req.param('id');
  const body = await c.req.json();
  const ids = body.ids;

  if (!Array.isArray(ids) || ids.some((id: unknown) => typeof id !== 'string')) {
    return c.json({ error: 'ids must be an array of strings' }, 400);
  }

  const update = db.prepare(
    'UPDATE lessons SET sortOrder = ? WHERE id = ? AND collectionId = ? AND userId = ?',
  );
  db.transaction((orderedIds: string[]) => {
    orderedIds.forEach((lessonId, index) => update.run(index, lessonId, collectionId, userId));
  })(ids);

  return c.json({ success: true });
});

export default app;
