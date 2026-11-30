import { imagesStorageBytes, insertImages, prepareLessonContent } from '../lib/image-assets';
import type { SQLQueryBindings } from 'bun:sqlite';
import { Hono } from 'hono';
import { db, LessonRow, TranscriptSegmentRow } from '../db';
import { countWords } from '../lib/html-to-markdown';
import { segmentWordsFor } from '../lib/segment-words';
import {
  getLanguageConfig,
  makeWordSegmentation,
  normalizeText,
  parseStoredSegmentWords,
  tokenizeWords,
  type LanguageConfig,
} from '../lib/languages';
import { lookupReadings } from '../lib/dictionary-db';
import { analyserReadings } from '../lib/ja-morphology';
import { resolveLanguage } from '../lib/active-language';
import { getCurrentUserId } from '../lib/user';
import { audioContentType, deleteAudioFile } from '../lib/audio-files';
import { entitlements, planLimitResponse } from '../lib/entitlements';
import { aggregateGrowthCheck, growingRowCheck, lessonTextBytes } from '../lib/storage-limits';
import {
  validateFiniteNumber,
  validateOwnedReference,
  validateSafeInteger,
} from '../lib/persisted-input';
import { ConcurrencyGate, gateMiddleware } from '../lib/concurrency-gate';
import {
  DEFAULT_SEARCH_LIMIT,
  MAX_QUERY_CHARS,
  MAX_SEARCH_LIMIT,
  searchLessonsInCorpus,
  type SearchableLesson,
} from '../lib/lesson-search';
import { searchBurstLimiter, type SearchBurstLimiter } from '../lib/rate-limit';

export interface LessonsRouteDeps {
  searchLimiter?: SearchBurstLimiter;
  searchGate?: ConcurrencyGate;
}

const defaultSearchGate = new ConcurrencyGate(8, 2);

/**
 * The words of a lesson, in document order, for the annotation layer (#289 4.4).
 *
 * Splits with the lesson's STORED segmentation, so the words asked about are the
 * words the reader draws (#289 4.2). A lesson with none falls back to the pack's
 * default engine, which is what the reader falls back to as well.
 *
 * Exported for its own test. Splitting any other way keys the readings to words
 * that no reader span carries, and the reader then prints nothing.
 */
export function lessonReadingWords(
  lesson: Pick<LessonRow, 'textContent' | 'segmentWords'>,
  pack: LanguageConfig,
): string[] {
  return tokenizeWords(
    lesson.textContent,
    pack,
    makeWordSegmentation(parseStoredSegmentWords(lesson.segmentWords)),
  ).map((token) => token.text);
}

export function makeLessonsRoutes(deps: LessonsRouteDeps = {}): Hono {
  const searchLimiter = deps.searchLimiter ?? searchBurstLimiter;
  const searchGate = deps.searchGate ?? defaultSearchGate;
  const app = new Hono();

  // GET /api/lessons/search — concordance sentence search across the learner's
  // active-language library (or one group / collection). Registered BEFORE /:id
  // so "search" is never captured as a lesson identifier.
  app.get('/search', gateMiddleware(searchGate), (c) => {
    const userId = getCurrentUserId(c);
    if (!searchLimiter.tryConsume(userId)) {
      c.header('Retry-After', '60');
      return c.json({ error: 'rate_limited', retryAfterSeconds: 60 }, 429);
    }

    const rawQ = c.req.query('q') ?? '';
    const q = normalizeText(rawQ).trim();
    if (!q) {
      return c.json({ error: 'q is required' }, 400);
    }
    if (q.length > MAX_QUERY_CHARS) {
      return c.json({ error: `q must be at most ${MAX_QUERY_CHARS} characters` }, 400);
    }

    const rawLimit = c.req.query('limit');
    let limit = DEFAULT_SEARCH_LIMIT;
    if (rawLimit !== undefined && rawLimit !== '') {
      if (!/^\d+$/.test(rawLimit)) {
        return c.json({ error: 'limit must be a positive integer' }, 400);
      }
      const parsed = Number.parseInt(rawLimit, 10);
      if (!Number.isSafeInteger(parsed) || parsed < 1) {
        return c.json({ error: 'limit must be a positive integer' }, 400);
      }
      limit = Math.min(parsed, MAX_SEARCH_LIMIT);
    }

    const lang = resolveLanguage(c.req.query('language'), userId);
    const groupId = c.req.query('groupId')?.trim() || undefined;
    const collectionId = c.req.query('collectionId')?.trim() || undefined;

    const where: string[] = ['l.userId = ?', 'l.language = ?'];
    const params: SQLQueryBindings[] = [userId, lang];

    if (groupId === 'ungrouped') {
      where.push('c.groupId IS NULL');
    } else if (groupId) {
      // Composite-PK join enforces tenant ownership on both collections and groups.
      where.push('c.groupId = ?', 'g.id IS NOT NULL');
      params.push(groupId);
    }

    if (collectionId) {
      where.push('l.collectionId = ?');
      params.push(collectionId);
    }

    const stmt = db.prepare(`
      SELECT
        l.id,
        l.title,
        l.collectionId,
        c.title AS collectionTitle,
        c.groupId AS groupId,
        g.name AS groupName,
        l.textContent,
        l.sourceType,
        l.segments,
        l.segmentWords
      FROM lessons l
      LEFT JOIN collections c
        ON c.id = l.collectionId AND c.userId = l.userId AND c.language = l.language
      LEFT JOIN collection_groups g
        ON g.id = c.groupId AND g.userId = c.userId
      WHERE ${where.join(' AND ')}
      ORDER BY l.lastReadAt DESC, l.sortOrder ASC, l.id ASC
    `);

    const pack = getLanguageConfig(lang);
    const rows = stmt.iterate(...params) as Iterable<SearchableLesson>;
    const result = searchLessonsInCorpus(rows, q, pack, { limit });
    return c.json(result);
  });

  // GET /api/lessons/:id
  // By-id routes scope to the active language (defense-in-depth): a stale
  // cross-language id 404s rather than reading/mutating another language's lesson.
  app.get('/:id', (c) => {
    const userId = getCurrentUserId(c);
    const id = c.req.param('id');
    const lang = resolveLanguage(c.req.query('language'), userId);
    const lesson = db
      .prepare('SELECT * FROM lessons WHERE id = ? AND userId = ? AND language = ?')
      .get(id, userId, lang) as LessonRow | undefined;

    if (!lesson) {
      return c.json({ error: 'Lesson not found' }, 404);
    }

    return c.json(lesson);
  });

  // GET /api/lessons/:id/segments (#185)
  // The audio-timestamped transcript segments for listen-along, in playback
  // order. Empty array until transcription is done (or for text lessons).
  app.get('/:id/segments', (c) => {
    const userId = getCurrentUserId(c);
    const id = c.req.param('id');
    const lang = resolveLanguage(c.req.query('language'), userId);
    const owned = db
      .prepare('SELECT 1 FROM lessons WHERE id = ? AND userId = ? AND language = ?')
      .get(id, userId, lang);
    if (!owned) {
      return c.json({ error: 'Lesson not found' }, 404);
    }
    const segments = db
      .prepare(
        'SELECT idx, startMs, endMs, text FROM transcript_segments WHERE userId = ? AND lessonId = ? ORDER BY idx ASC',
      )
      .all(userId, id) as Pick<TranscriptSegmentRow, 'idx' | 'startMs' | 'endMs' | 'text'>[];
    return c.json(segments);
  });

  // GET /api/lessons/:id/readings (#289 4.4)
  // Per-word readings for the reader's annotation layer, keyed by the FOLDED word
  // so the client can look one up with the same key it already folds for word
  // state. `{}` when the language declares no annotation source.
  //
  // The SERVER derives the word list. The client cannot: it tokenizes one
  // markdown AST leaf at a time and never holds the whole lesson's vocabulary, so
  // asking it for a word list would mean collecting across every block first.
  // The lesson row already carries `textContent` and its stored segmentation, so
  // one request replaces what would otherwise be a lookup per unique word.
  app.get('/:id/readings', (c) => {
    const userId = getCurrentUserId(c);
    const id = c.req.param('id');
    const lang = resolveLanguage(c.req.query('language'), userId);
    const lesson = db
      .prepare(
        'SELECT textContent, segmentWords FROM lessons WHERE id = ? AND userId = ? AND language = ?',
      )
      .get(id, userId, lang) as Pick<LessonRow, 'textContent' | 'segmentWords'> | undefined;
    if (!lesson) {
      return c.json({ error: 'Lesson not found' }, 404);
    }

    const pack = getLanguageConfig(lang);
    const source = pack.pronunciation.annotation;
    if (!source) return c.json({});

    // 'analyser' reads the sentence, so it answers what a dictionary cannot: a
    // reading that follows the context, and a reading for an inflected form that
    // is nobody's headword. It stores nothing, so it also applies to a lesson
    // imported before this shipped.
    if (source === 'analyser') {
      const readings = analyserReadings(lesson.textContent, pack);
      // A null answer means the analyser is unavailable. Fall through to the
      // dictionary rather than answer nothing, so the reader keeps what it can.
      if (readings) return c.json(Object.fromEntries(readings));
    }

    return c.json(Object.fromEntries(lookupReadings(lessonReadingWords(lesson, pack), lang)));
  });

  // GET /api/lessons/:id/audio (#185)
  // Range-seekable audio serving for the listen-along player. Seeking a long
  // podcast in <audio> requires honoring `Range` with 206 + Content-Range —
  // browsers refuse to scrub otherwise. The browser talks to Hono directly
  // (the Next proxy was removed in #188), so nothing strips these headers.
  app.get('/:id/audio', async (c) => {
    const userId = getCurrentUserId(c);
    const id = c.req.param('id');
    const lang = resolveLanguage(c.req.query('language'), userId);
    const lesson = db
      .prepare('SELECT audioPath FROM lessons WHERE id = ? AND userId = ? AND language = ?')
      .get(id, userId, lang) as { audioPath: string | null } | undefined;
    if (!lesson?.audioPath) {
      return c.json({ error: 'Lesson has no audio' }, 404);
    }
    const file = Bun.file(lesson.audioPath);
    if (!(await file.exists())) {
      return c.json({ error: 'Audio file is missing' }, 404);
    }
    const size = file.size;
    const contentType = audioContentType(lesson.audioPath);

    const range = c.req.header('range');
    const match = range?.match(/^bytes=(\d*)-(\d*)$/);
    if (match && (match[1] !== '' || match[2] !== '')) {
      // Suffix form (bytes=-N) means "the last N bytes".
      const start =
        match[1] === '' ? Math.max(0, size - parseInt(match[2], 10)) : parseInt(match[1], 10);
      let end = match[1] !== '' && match[2] !== '' ? parseInt(match[2], 10) : size - 1;
      end = Math.min(end, size - 1);
      if (start > end || start >= size) {
        return new Response(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${size}` },
        });
      }
      return new Response(file.slice(start, end + 1), {
        status: 206,
        headers: {
          'Content-Type': contentType,
          'Content-Range': `bytes ${start}-${end}/${size}`,
          'Content-Length': String(end - start + 1),
          'Accept-Ranges': 'bytes',
        },
      });
    }

    return new Response(file, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(size),
        'Accept-Ranges': 'bytes',
      },
    });
  });

  // POST /api/lessons/:id/retry-transcription (#185)
  // Re-queue a failed transcription (error → pending, counter reset) so the
  // import UI's Retry button works after fixing the ASR server / config.
  app.post('/:id/retry-transcription', (c) => {
    const userId = getCurrentUserId(c);
    const id = c.req.param('id');
    const lang = resolveLanguage(c.req.query('language'), userId);
    const changed = db
      .prepare(
        `UPDATE lessons
          SET transcriptionStatus = 'pending', transcriptionError = NULL, transcriptionAttempts = 0
        WHERE id = ? AND userId = ? AND language = ? AND transcriptionStatus = 'error'`,
      )
      .run(id, userId, lang).changes;
    if (changed === 0) {
      return c.json({ error: 'Lesson has no failed transcription to retry' }, 404);
    }
    return c.json({ success: true });
  });

  // PUT /api/lessons/:id
  app.put('/:id', async (c) => {
    const userId = getCurrentUserId(c);
    const id = c.req.param('id');
    const body = await c.req.json();
    const collectionIdError = validateOwnedReference(
      'collections',
      body.collectionId,
      userId,
      'collectionId',
      { nullable: false },
    );
    if (collectionIdError) return c.json({ error: collectionIdError }, 400);
    if (body.title !== undefined && typeof body.title !== 'string') {
      return c.json({ error: 'title must be a string' }, 400);
    }
    if (body.textContent !== undefined && typeof body.textContent !== 'string') {
      return c.json({ error: 'textContent must be a string' }, 400);
    }
    const sortOrderError = validateSafeInteger(body.sortOrder, 'sortOrder', { min: 0 });
    if (sortOrderError) return c.json({ error: sortOrderError }, 400);
    const language = resolveLanguage(c.req.query('language'), userId);
    const existing = db
      .prepare(
        'SELECT title, textContent, collectionId FROM lessons WHERE id = ? AND userId = ? AND language = ?',
      )
      .get(id, userId, language) as
      | { title: string; textContent: string; collectionId: string }
      | undefined;

    const prepared =
      existing && (body.textContent !== undefined || body.collectionId !== undefined)
        ? prepareLessonContent(body.textContent ?? existing.textContent, {
            userId,
            collectionId: body.collectionId ?? existing.collectionId,
            lessonId: id,
          })
        : null;
    const updates: string[] = [];
    const values: SQLQueryBindings[] = [];

    // Text ingress (#289): lesson edits get NFC'd like every other import path.
    if (body.title !== undefined) {
      updates.push('title = ?');
      values.push(normalizeText(body.title));
    }
    if (prepared) {
      const textContent = prepared.markdown;
      updates.push('textContent = ?');
      values.push(textContent);
      updates.push('wordCount = ?');
      values.push(countWords(textContent, getLanguageConfig(language)));
      // Re-segment with the text (#289 4.2). A stale list would keep matching
      // words the edit removed and miss the ones it added.
      updates.push('segmentWords = ?');
      values.push(segmentWordsFor(textContent, getLanguageConfig(language)));
    }
    if (body.sortOrder !== undefined) {
      updates.push('sortOrder = ?');
      values.push(body.sortOrder);
    }
    if (body.collectionId !== undefined) {
      updates.push('collectionId = ?');
      values.push(body.collectionId);
    }

    updates.push('lastReadAt = ?');
    values.push(new Date().toISOString());
    values.push(id);
    values.push(userId);
    values.push(language);

    let checks = [] as Array<{
      metric: 'maxLessonTextBytes' | 'maxLessonTextBytesTotal';
      requested: number;
    }>;
    if (existing && (body.title !== undefined || prepared)) {
      const nextTitle = body.title !== undefined ? normalizeText(body.title) : existing.title;
      const nextText = prepared?.markdown ?? existing.textContent;
      const previousBytes = lessonTextBytes(existing.textContent, existing.title);
      const nextBytes = lessonTextBytes(nextText, nextTitle);
      checks = [
        ...growingRowCheck('maxLessonTextBytes', nextBytes, previousBytes),
        ...aggregateGrowthCheck(
          'maxLessonTextBytesTotal',
          nextBytes + imagesStorageBytes(prepared?.images ?? []),
          previousBytes,
        ),
      ] as typeof checks;
    }

    const verdict = entitlements.reserveCount(userId, checks, () => {
      if (existing && prepared)
        insertImages(userId, body.collectionId ?? existing.collectionId, id, prepared.images);
      db.prepare(
        `UPDATE lessons SET ${updates.join(', ')} WHERE id = ? AND userId = ? AND language = ?`,
      ).run(...values);
    });
    if (!verdict.allowed) return planLimitResponse(c, verdict);

    return c.json({ success: true });
  });

  // DELETE /api/lessons/:id
  app.delete('/:id', (c) => {
    const userId = getCurrentUserId(c);
    const id = c.req.param('id');
    const lang = resolveLanguage(c.req.query('language'), userId);
    let audioPath: string | null = null;
    db.transaction(() => {
      const owned = db
        .prepare('SELECT audioPath FROM lessons WHERE id = ? AND userId = ? AND language = ?')
        .get(id, userId, lang) as { audioPath: string | null } | undefined;
      if (!owned) return;
      audioPath = owned.audioPath;

      // Vocabulary is portable after its source lesson is removed.
      db.prepare('UPDATE vocab SET bookId = NULL WHERE bookId = ? AND userId = ?').run(id, userId);
      // FK enforcement is off app-wide, so cascade the segments manually.
      db.prepare('DELETE FROM transcript_segments WHERE userId = ? AND lessonId = ?').run(
        userId,
        id,
      );
      db.prepare('DELETE FROM image_assets WHERE lessonId = ? AND userId = ?').run(id, userId);
      db.prepare('DELETE FROM lessons WHERE id = ? AND userId = ? AND language = ?').run(
        id,
        userId,
        lang,
      );
    })();
    // The audio file is outside the transaction by nature; unlink after the row
    // is gone so a failed delete never orphans a lesson that points at nothing.
    deleteAudioFile(audioPath);
    return c.json({ success: true });
  });

  // PUT /api/lessons/:id/progress
  app.put('/:id/progress', async (c) => {
    const userId = getCurrentUserId(c);
    const id = c.req.param('id');
    const lang = resolveLanguage(c.req.query('language'), userId);
    const body = await c.req.json();
    const now = new Date().toISOString();

    const scrollError = validateSafeInteger(body.scrollPosition, 'scrollPosition', { min: 0 });
    if (scrollError) return c.json({ error: scrollError }, 400);
    const percentError = validateFiniteNumber(body.percentComplete, 'percentComplete', {
      min: 0,
      max: 100,
    });
    if (percentError) return c.json({ error: percentError }, 400);

    const existing = db
      .prepare('SELECT id, collectionId FROM lessons WHERE id = ? AND userId = ? AND language = ?')
      .get(id, userId, lang) as { id: string; collectionId: string | null } | undefined;
    if (!existing) {
      return c.json({ error: 'Lesson not found' }, 404);
    }

    db.prepare(
      `
    UPDATE lessons SET
      progress_scrollPosition = ?,
      progress_percentComplete = ?,
      lastReadAt = ?
    WHERE id = ? AND userId = ? AND language = ?
  `,
    ).run(body.scrollPosition ?? 0, body.percentComplete ?? 0, now, id, userId, lang);

    if (existing.collectionId) {
      db.prepare('UPDATE collections SET lastReadAt = ? WHERE id = ? AND userId = ?').run(
        now,
        existing.collectionId,
        userId,
      );
    }

    return c.json({ success: true });
  });

  return app;
}

const app = makeLessonsRoutes();
export default app;
