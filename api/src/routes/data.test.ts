import '../test-guard';
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { db } from '../db';
import type { CacheAcceptedInput } from '../lib/dictionary-db';
import type { VocabReportBackup } from '../lib/vocab-test-report-store';
import { buildUserExport } from '../lib/user-export';
import { libraryLessonIdFor, loadLibraryBook } from '../lib/library-content';
import path from 'path';
import {
  makeEntitlements,
  NO_STORAGE_LIMITS,
  setEntitlementsEngineForTests,
  type PlanLimits,
} from '../lib/entitlements';

const {
  default: app,
  MAX_RESTORE_BODY_BYTES,
  MAX_NON_FREE_RESTORE_BODY_BYTES,
  RestoreInFlightLimiter,
} = await import('../routes/data');

const TABLES = [
  'reader_annotations',
  'vocab_test_report_deliveries',
  'vocab_test_reports',
  'cached_senses',
  'cached_related_forms',
  'cached_entries',
  'collections',
  'collection_groups',
  'lessons',
  'vocab',
  'knownWords',
  'clozeSentences',
  'journal_entries',
  'dailyStats',
  'learner_events',
  'onboarding_progress',
  'learner_profiles',
  'wordCards',
  'wordReviewLog',
];

function reset() {
  for (const t of TABLES) db.prepare(`DELETE FROM ${t}`).run();
}

function importData(payload: unknown) {
  return app.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

const TS = '2026-01-01T00:00:00Z';

describe('reader annotation backup', () => {
  beforeEach(reset);
  afterEach(reset);

  test('round trips annotations privately and rejects foreign IDs and invalid references', async () => {
    const annotation = {
      id: 'ann-backup',
      collectionId: 'book-backup',
      lessonId: 'lesson-backup',
      blockIndex: 1,
      startWord: 0,
      endWord: 1,
      quoteText: 'hello world',
      note: 'note',
      color: 'sage',
      createdAt: TS,
      updatedAt: TS,
      isPublic: 1,
      publicBookKey: 'forged',
    };
    const payload = {
      collections: [{ id: 'book-backup', title: 'Book' }],
      lessons: [
        {
          id: 'lesson-backup',
          collectionId: 'book-backup',
          title: 'Lesson',
          textContent: 'hello world',
        },
      ],
      readerAnnotations: [annotation],
    };
    expect((await importData(payload)).status).toBe(200);
    expect(
      db
        .prepare('SELECT isPublic, publicBookKey FROM reader_annotations WHERE id = ?')
        .get(annotation.id),
    ).toEqual({ isPublic: 0, publicBookKey: null });
    const backup = buildUserExport('local');
    reset();
    expect((await importData(backup)).status).toBe(200);
    expect(buildUserExport('local').readerAnnotations).toHaveLength(1);
    expect(
      (
        await importData({
          readerAnnotations: [{ ...annotation, id: 'other', lessonId: 'missing' }],
        })
      ).status,
    ).toBe(400);
    db.prepare('UPDATE reader_annotations SET userId = ? WHERE id = ?').run(
      'foreign',
      annotation.id,
    );
    expect((await importData(payload)).status).toBe(409);
  });
});

describe('portable vocabulary test reports', () => {
  beforeEach(reset);
  afterEach(reset);

  const attemptId = '52fc27b5-c354-4f32-9873-be701eb87161';
  const report: VocabReportBackup = {
    snapshot: {
      attemptId,
      takenAt: '2026-01-01T00:00:00.000Z',
      locale: 'ru',
      estimate: 4000,
      margin: 500,
      low: 3500,
      high: 4500,
      capped: false,
      level: 'B2',
      bookSlugs: ['former-library-book'],
    },
    books: [{ slug: 'former-library-book', title: 'Сохранённая рекомендация' }],
  };

  test('exports display data only, and restores without requeueing delivery', async () => {
    const exported = await importData({
      vocabTestReports: [{ ...report, userId: 'another-account', deliveryStatus: 'pending' }],
    });
    expect(exported.status).toBe(200);
    expect(buildUserExport('local').vocabTestReports).toEqual([report]);
    expect(buildUserExport('another-account').vocabTestReports ?? []).toEqual([]);
    const reportStatus = db.prepare(
      'SELECT deliveryStatus FROM vocab_test_reports WHERE userId = ? AND attemptId = ?',
    );
    expect(reportStatus.get('local', attemptId)).toEqual({ deliveryStatus: 'restored' });
    expect(db.prepare('SELECT COUNT(*) AS n FROM vocab_test_report_deliveries').get()).toEqual({
      n: 0,
    });

    db.prepare('UPDATE vocab_test_reports SET deliveryStatus = ? WHERE userId = ?').run(
      'sent',
      'local',
    );
    const oldBackup = await importData({ vocabTestReports: [report] });
    expect(oldBackup.status).toBe(200);
    expect(reportStatus.get('local', attemptId)).toEqual({ deliveryStatus: 'sent' });
  });

  test('exports the full report history even though the account page is paginated', async () => {
    const rows = Array.from({ length: 35 }, (_, index) => {
      const suffix = (index + 1).toString(16).padStart(12, '0');
      return {
        snapshot: {
          ...report.snapshot,
          attemptId: `90000000-0000-4000-8000-${suffix}`,
          bookSlugs: [],
        },
        books: [],
      };
    });
    const response = await importData({ vocabTestReports: rows });
    expect(response.status).toBe(200);
    const exported = buildUserExport('local').vocabTestReports;
    expect(exported).toHaveLength(rows.length);
    expect(new Set(exported.map((item) => item.snapshot.attemptId))).toEqual(
      new Set(rows.map((item) => item.snapshot.attemptId)),
    );
  });

  test('rejects malformed report metadata before writing any backup rows', async () => {
    const response = await importData({
      vocabTestReports: [{ ...report, books: [{ slug: 'unrelated', title: 'Bad reference' }] }],
    });
    expect(response.status).toBe(400);
    expect(buildUserExport('local').vocabTestReports ?? []).toEqual([]);
  });
});

const LIMITED: PlanLimits = {
  ...NO_STORAGE_LIMITS,
  phraseSelectionWords: 6,
  journalWordsPerMonth: 1_000,
  maxCollections: 1,
  maxLessons: 1,
  llmRequestsPerMonth: 0,
  ttsCharsPerMonth: 0,
  wordGlossesPerMonth: 1_000,
  phraseTranslationsPerDay: 10,
  contextTranslationsPerDay: 10,
  audioTranscriptionMinutesPerMonth: 0,
};

function installLimitedEngine(compedPlan: 'cloud' | 'plus' | null = null) {
  return setEntitlementsEngineForTests(
    makeEntitlements({
      enforced: true,
      freeTierEnabled: true,
      exemptEmails: new Set(),
      prices: [],
      planLimits: { free: LIMITED, cloud: LIMITED, plus: LIMITED, max: LIMITED },
      resolveEmail: () => null,
      isByok: () => false,
      compedPlan: () => compedPlan,
      now: () => new Date('2026-07-15T12:00:00Z'),
    }),
  );
}

function seedCollection(id: string, title = id) {
  db.prepare(
    `INSERT INTO collections
      (id, title, author, language, createdAt, lastReadAt, userId)
     VALUES (?, ?, 'Unknown', 'af', ?, ?, 'local')`,
  ).run(id, title, TS, TS);
}

function seedLesson(id: string, collectionId: string, title = id) {
  db.prepare(
    `INSERT INTO lessons
      (id, collectionId, title, textContent, wordCount, language, createdAt, lastReadAt, userId)
     VALUES (?, ?, ?, 'old', 1, 'af', ?, ?, 'local')`,
  ).run(id, collectionId, title, TS, TS);
}

describe('data import/restore — language partitioning', () => {
  beforeEach(reset);
  afterEach(reset);

  test('restores language + previously-dropped columns; no cross-language row collapse', async () => {
    const res = await importData({
      collectionGroups: [{ id: 'g1', name: 'Group', sortOrder: 3, createdAt: TS }],
      collections: [
        {
          id: 'c_af',
          title: 'AF',
          language: 'af',
          groupId: 'g1',
          sortOrder: 2,
          createdAt: TS,
          lastReadAt: TS,
        },
        {
          id: 'c_de',
          title: 'DE',
          language: 'de',
          groupId: null,
          sortOrder: 1,
          createdAt: TS,
          lastReadAt: TS,
        },
      ],
      // Same word in two languages must NOT collapse (compound PK word, language).
      knownWords: [
        { word: 'die', language: 'af', state: 'known' },
        { word: 'die', language: 'de', state: 'level2' },
      ],
      // Same date in two languages must NOT collapse; ankiReviews + sessionStartedAt
      // must survive (they were dropped by the old import column list).
      dailyStats: [
        {
          date: '2026-06-20',
          language: 'af',
          minutesRead: 10,
          ankiReviews: 5,
          sessionStartedAt: '2026-06-20T08:00:00Z',
        },
        {
          date: '2026-06-20',
          language: 'de',
          minutesRead: 3,
          ankiReviews: 2,
          sessionStartedAt: '2026-06-20T09:00:00Z',
        },
      ],
      // blacklisted is a value-bearing column that the old import dropped → reset to 0.
      clozeSentences: [
        {
          id: 'cs1',
          sentence: 'Ek lees.',
          clozeWord: 'lees',
          clozeIndex: 1,
          translation: 'I read.',
          source: 'tatoeba',
          collection: 'random',
          nextReview: TS,
          blacklisted: 1,
          language: 'de',
        },
      ],
    });
    expect(res.status).toBe(200);

    // Groups restored, so collections' groupId resolves.
    expect(
      (db.prepare('SELECT COUNT(*) AS n FROM collection_groups').get() as { n: number }).n,
    ).toBe(1);

    // collections: language + groupId + sortOrder all preserved.
    const cAf = db
      .prepare("SELECT language, groupId, sortOrder FROM collections WHERE id = 'c_af'")
      .get() as {
      language: string;
      groupId: string | null;
      sortOrder: number;
    };
    expect(cAf).toEqual({ language: 'af', groupId: 'g1', sortOrder: 2 });
    expect(
      (
        db.prepare("SELECT language FROM collections WHERE id = 'c_de'").get() as {
          language: string;
        }
      ).language,
    ).toBe('de');

    // knownWords: both languages survive.
    const kw = db
      .prepare("SELECT language, state FROM knownWords WHERE word = 'die' ORDER BY language")
      .all() as { language: string; state: string }[];
    expect(kw).toEqual([
      { language: 'af', state: 'known' },
      { language: 'de', state: 'level2' },
    ]);

    // dailyStats: both languages survive; ankiReviews + sessionStartedAt preserved.
    const ds = db
      .prepare(
        "SELECT language, minutesRead, ankiReviews, sessionStartedAt FROM dailyStats WHERE date = '2026-06-20' ORDER BY language",
      )
      .all() as {
      language: string;
      minutesRead: number;
      ankiReviews: number;
      sessionStartedAt: string;
    }[];
    expect(ds).toEqual([
      { language: 'af', minutesRead: 10, ankiReviews: 5, sessionStartedAt: '2026-06-20T08:00:00Z' },
      { language: 'de', minutesRead: 3, ankiReviews: 2, sessionStartedAt: '2026-06-20T09:00:00Z' },
    ]);

    // clozeSentences: language + blacklisted both preserved (blacklisted was reset before).
    const cs = db
      .prepare("SELECT language, blacklisted FROM clozeSentences WHERE id = 'cs1'")
      .get() as { language: string; blacklisted: number };
    expect(cs).toEqual({ language: 'de', blacklisted: 1 });
  });

  test('legacy backups with no language field restore as Afrikaans', async () => {
    await importData({
      knownWords: [{ word: 'hond', state: 'known' }], // pre-multi-language shape
      dailyStats: [{ date: '2026-05-01', minutesRead: 4 }],
    });
    expect(
      (
        db.prepare("SELECT language FROM knownWords WHERE word = 'hond'").get() as {
          language: string;
        }
      ).language,
    ).toBe('af');
    expect(
      (
        db.prepare("SELECT language FROM dailyStats WHERE date = '2026-05-01'").get() as {
          language: string;
        }
      ).language,
    ).toBe('af');
  });

  test('round-trips known-word domains and accepts references created by the same backup', async () => {
    const res = await importData({
      collectionGroups: [{ id: 'g1', name: 'Group' }],
      collections: [{ id: 'c1', title: 'Collection', groupId: 'g1' }],
      lessons: [{ id: 'l1', title: 'Lesson', collectionId: 'c1', textContent: '' }],
      vocab: [{ id: 'v1', text: 'huis', state: 'known', bookId: 'l1' }],
      knownWords: [{ word: 'huis', state: 'known', domain: 'daily_life' }],
      clozeSentences: [
        {
          id: 'z1',
          sentence: 'Die huis.',
          clozeWord: 'huis',
          clozeIndex: 1,
          translation: 'The house.',
          vocabEntryId: 'v1',
        },
      ],
    });

    expect(res.status).toBe(200);
    expect(
      db.prepare("SELECT domain FROM knownWords WHERE userId = 'local' AND word = 'huis'").get(),
    ).toEqual({ domain: 'daily_life' });
    expect(
      db.prepare("SELECT bookId FROM vocab WHERE userId = 'local' AND id = 'v1'").get(),
    ).toEqual({ bookId: 'l1' });

    const exported = (await (await app.request('/')).json()) as {
      knownWords: Array<{ word: string; domain: string | null }>;
    };
    expect(exported.knownWords.find((row) => row.word === 'huis')?.domain).toBe('daily_life');
  });

  test('round-trips a legacy dangling vocab bookId by clearing only the pointer', async () => {
    db.prepare(
      `INSERT INTO vocab
        (id, text, type, sentence, translation, state, stateUpdatedAt, bookId, language, createdAt, userId)
       VALUES ('dangling', 'huis', 'word', '', '', 'new', ?, 'deleted-book', 'af', ?, 'local')`,
    ).run(TS, TS);

    const exported = await (await app.request('/')).json();
    db.prepare("DELETE FROM vocab WHERE id = 'dangling' AND userId = 'local'").run();

    const restored = await importData(exported);
    expect(restored.status).toBe(200);
    expect(
      db.prepare("SELECT bookId FROM vocab WHERE id = 'dangling' AND userId = 'local'").get(),
    ).toEqual({ bookId: null });
  });

  test('rejects invalid domains, cloze indexes, and unowned restore references', async () => {
    expect(
      (
        await importData({
          knownWords: [{ word: 'huis', state: 'known', domain: 'made_up' }],
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await importData({
          clozeSentences: [
            {
              id: 'z1',
              sentence: 'x',
              clozeWord: 'x',
              clozeIndex: 0.5,
              translation: 'x',
            },
          ],
        })
      ).status,
    ).toBe(400);

    for (const payload of [
      { collections: [{ id: 'c1', title: 'x', groupId: 'missing' }] },
      { lessons: [{ id: 'l1', title: 'x', collectionId: 'missing' }] },
      {
        clozeSentences: [
          {
            id: 'z1',
            sentence: 'x',
            clozeWord: 'x',
            clozeIndex: 0,
            translation: 'x',
            vocabEntryId: 'missing',
          },
        ],
      },
    ]) {
      const response = await importData(payload);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: expect.stringContaining('missing') });
    }

    for (const collectionId of [undefined, '']) {
      const response = await importData({
        lessons: [{ id: 'lesson-without-parent', title: 'x', collectionId }],
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: expect.stringContaining('lessons.collectionId'),
      });
    }
  });

  test('export includes language and collection_groups', async () => {
    db.prepare(
      "INSERT INTO knownWords (word, language, state) VALUES ('kat', 'de', 'known')",
    ).run();
    db.prepare(
      "INSERT INTO collection_groups (id, name, sortOrder, createdAt) VALUES ('g9', 'G', 0, ?)",
    ).run(TS);

    const res = await app.request('/');
    const data = (await res.json()) as {
      knownWords: { word: string; language: string }[];
      collectionGroups: { id: string }[];
    };
    expect(data.knownWords.find((w) => w.word === 'kat')?.language).toBe('de');
    expect(data.collectionGroups.map((g) => g.id)).toContain('g9');
  });
});

describe('learning-data takeout', () => {
  beforeEach(reset);
  afterEach(reset);

  test('keeps the meaning language through export and restore, and accepts old backups', async () => {
    const rows = [
      { id: 'tl-1', text: 'inu', translation: '犬', translationLang: 'ja', language: 'de' },
      { id: 'tl-2', text: 'cat', translation: 'cat', language: 'de' },
      { id: 'tl-3', text: 'bad', translation: 'x', translationLang: 'xx', language: 'de' },
      { id: 'tl-4', text: 'empty', translation: '', translationLang: 'en', language: 'de' },
    ];
    expect((await importData({ vocab: rows })).status).toBe(200);
    const langs = () =>
      db.prepare("SELECT id, translationLang FROM vocab WHERE id LIKE 'tl-%' ORDER BY id").all();
    const expected = [
      { id: 'tl-1', translationLang: 'ja' },
      { id: 'tl-2', translationLang: null },
      { id: 'tl-3', translationLang: null },
      { id: 'tl-4', translationLang: null },
    ];
    expect(langs()).toEqual(expected);

    const exported = (await (await app.request('/')).json()) as {
      vocab: Array<{ id: string; translationLang: string | null }>;
    };
    expect(exported.vocab.find((v) => v.id === 'tl-1')?.translationLang).toBe('ja');
    db.prepare("DELETE FROM vocab WHERE id LIKE 'tl-%'").run();
    expect((await importData({ vocab: exported.vocab })).status).toBe(200);
    expect(langs()).toEqual(expected);
    expect((await importData({ vocab: [{ id: 'tl-5', translationLang: 7 }] })).status).toBe(400);
  });

  test('round-trips collections, reading position, vocabulary, SRS state, journal and stats', async () => {
    const original = {
      collectionGroups: [{ id: 'takeout-group', name: 'My shelf' }],
      collections: [
        {
          id: 'takeout-collection',
          title: 'My reader',
          groupId: 'takeout-group',
          language: 'de',
        },
      ],
      lessons: [
        {
          id: 'takeout-lesson',
          collectionId: 'takeout-collection',
          title: 'Kapitel eins',
          textContent: 'Ich lese jeden Tag.',
          progress_scrollPosition: 418,
          progress_percentComplete: 62.5,
          language: 'de',
        },
      ],
      vocab: [
        {
          id: 'takeout-vocab',
          text: 'lese',
          state: 'level3',
          reviewCount: 7,
          bookId: 'takeout-lesson',
          language: 'de',
        },
      ],
      knownWords: [{ word: 'tag', state: 'known', domain: 'daily_life', language: 'de' }],
      clozeSentences: [
        {
          id: 'takeout-cloze',
          sentence: 'Ich lese jeden Tag.',
          clozeWord: 'lese',
          clozeIndex: 1,
          translation: 'I read every day.',
          source: 'mined',
          collection: 'mined',
          vocabEntryId: 'takeout-vocab',
          masteryLevel: 75,
          nextReview: '2026-01-08T00:00:00Z',
          reviewCount: 9,
          lastReviewed: TS,
          timesCorrect: 8,
          timesIncorrect: 1,
          language: 'de',
        },
      ],
      journalEntries: [
        {
          id: 'takeout-journal',
          body: 'Heute habe ich gelesen.',
          status: 'submitted',
          entryDate: '2026-01-01',
          language: 'de',
        },
      ],
      dailyStats: [
        {
          date: '2026-01-01',
          language: 'de',
          minutesRead: 18,
          clozePracticed: 12,
        },
      ],
    };

    expect((await importData(original)).status).toBe(200);

    const exportResponse = await app.request('/');
    expect(exportResponse.status).toBe(200);
    expect(exportResponse.headers.get('cache-control')).toBe('private, no-store');
    expect(exportResponse.headers.get('content-disposition')).toMatch(
      /^attachment; filename="readfox-learning-data-\d{4}-\d{2}-\d{2}\.json"$/,
    );
    const before = (await exportResponse.json()) as Record<string, unknown>;
    expect(before).toMatchObject({
      format: 'lector-learning-data',
      version: 1,
      lessons: [
        {
          id: 'takeout-lesson',
          progress_scrollPosition: 418,
          progress_percentComplete: 62.5,
        },
      ],
      clozeSentences: [
        {
          id: 'takeout-cloze',
          masteryLevel: 75,
          nextReview: '2026-01-08T00:00:00Z',
          reviewCount: 9,
          timesCorrect: 8,
          timesIncorrect: 1,
        },
      ],
      // Asserted on the export itself (not just the final equality check):
      // if the builder dropped journals, both exports would be empty and the
      // round-trip would still "pass" while losing every entry (#294).
      journalEntries: [
        {
          id: 'takeout-journal',
          body: 'Heute habe ich gelesen.',
          status: 'submitted',
          entryDate: '2026-01-01',
          language: 'de',
          wordCount: 4,
        },
      ],
      dailyStats: [{ date: '2026-01-01', minutesRead: 18, clozePracticed: 12 }],
    });

    reset();
    expect((await importData(before)).status).toBe(200);
    const after = (await (await app.request('/')).json()) as Record<string, unknown>;
    const beforeState = { ...before };
    const afterState = { ...after };
    delete beforeState.exportedAt;
    delete afterState.exportedAt;
    expect(afterState).toEqual(beforeState);
  });

  test('rejects an identified takeout version this server cannot restore', async () => {
    const response = await importData({ format: 'lector-learning-data', version: 99 });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: 'Unsupported lector-learning-data version',
    });
  });
});

describe('restore is transactional (#237)', () => {
  beforeEach(reset);
  afterEach(reset);

  test('a malformed row rolls back the whole restore', async () => {
    const res = await importData({
      collections: [{ id: 'c_ok', title: 'Fine', language: 'af', createdAt: TS, lastReadAt: TS }],
      knownWords: [{ word: 'goed', language: 'af', state: 'known' }],
      // sentence is NOT NULL — metadata validation rejects the envelope before
      // the transaction starts, so earlier valid rows cannot land either.
      clozeSentences: [
        { id: 'cs_bad', clozeWord: 'w', clozeIndex: 0, translation: 't', nextReview: TS },
      ],
    });
    expect(res.status).toBe(400);

    // Nothing from the payload survives — including the rows that inserted
    // cleanly before the bad one.
    expect((db.prepare('SELECT COUNT(*) AS n FROM collections').get() as { n: number }).n).toBe(0);
    expect((db.prepare('SELECT COUNT(*) AS n FROM knownWords').get() as { n: number }).n).toBe(0);
    expect((db.prepare('SELECT COUNT(*) AS n FROM clozeSentences').get() as { n: number }).n).toBe(
      0,
    );
  });

  test('a valid restore still lands in full', async () => {
    const res = await importData({
      collections: [{ id: 'c1', title: 'Book', language: 'af', createdAt: TS, lastReadAt: TS }],
      knownWords: [{ word: 'huis', language: 'af', state: 'known' }],
    });
    expect(res.status).toBe(200);
    expect((db.prepare('SELECT COUNT(*) AS n FROM collections').get() as { n: number }).n).toBe(1);
    expect((db.prepare('SELECT COUNT(*) AS n FROM knownWords').get() as { n: number }).n).toBe(1);
  });

  test('accepted dictionary entries round-trip under the restorer, never a payload userId', async () => {
    const payload = {
      acceptedDictionaryEntries: [
        {
          userId: 'victim-user',
          word: 'zzportable',
          language: 'af',
          senses: [{ partOfSpeech: 'noun', gloss: 'portable meaning' }],
          relatedForms: [{ form: 'zzportability', relation: 'derived from' }],
          sourceSentence: 'private learner sentence',
        },
      ],
    };
    const first = await importData(payload);
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as {
      imported: { acceptedDictionaryEntries: number };
    };
    expect(firstBody.imported.acceptedDictionaryEntries).toBe(1);
    expect(
      db
        .prepare(
          'SELECT userId, sourceSentence FROM cached_entries WHERE word = ? AND language = ?',
        )
        .get('zzportable', 'af'),
    ).toEqual({ userId: 'local', sourceSentence: 'private learner sentence' });

    // Re-restoring replaces this tenant's children rather than duplicating or
    // touching a foreign tenant.
    expect((await importData(payload)).status).toBe(200);
    expect(
      db
        .prepare('SELECT COUNT(*) AS n FROM cached_senses WHERE userId = ? AND word = ?')
        .get('local', 'zzportable'),
    ).toEqual({ n: 1 });

    const exported = (await (await app.request('/')).json()) as {
      acceptedDictionaryEntries: CacheAcceptedInput[];
    };
    expect(exported.acceptedDictionaryEntries).toEqual([
      {
        word: 'zzportable',
        language: 'af',
        senses: [{ partOfSpeech: 'noun', gloss: 'portable meaning' }],
        sourceSentence: 'private learner sentence',
        relatedForms: [{ form: 'zzportability', relation: 'derived from' }],
      },
    ]);
  });

  test('invalid accepted dictionary content rejects before any restore write', async () => {
    const response = await importData({
      collections: [{ id: 'must-not-land', title: 'Nope', createdAt: TS, lastReadAt: TS }],
      acceptedDictionaryEntries: [
        {
          word: 'bad',
          language: 'af',
          senses: [{ partOfSpeech: 'noun', gloss: 'x'.repeat(513) }],
        },
      ],
    });
    expect(response.status).toBe(400);
    expect(db.prepare('SELECT COUNT(*) AS n FROM collections').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM cached_entries').get()).toEqual({ n: 0 });
  });
});

describe('restore enforces Free library and request bounds', () => {
  beforeEach(reset);
  afterEach(reset);

  test('rejects net-new collections and lessons at their caps before any restore write', async () => {
    seedCollection('at-cap');
    seedLesson('lesson-at-cap', 'at-cap');
    const restoreEngine = installLimitedEngine();

    try {
      const collectionResponse = await importData({
        collections: [{ id: 'new-collection', title: 'Nope' }],
        knownWords: [{ word: 'must-not-land', state: 'known' }],
      });
      expect(collectionResponse.status).toBe(429);
      expect(await collectionResponse.json()).toMatchObject({
        error: 'plan_limit',
        metric: 'maxCollections',
      });

      const lessonResponse = await importData({
        lessons: [{ id: 'new-lesson', collectionId: 'at-cap', title: 'Nope' }],
        knownWords: [{ word: 'still-must-not-land', state: 'known' }],
      });
      expect(lessonResponse.status).toBe(429);
      expect(await lessonResponse.json()).toMatchObject({
        error: 'plan_limit',
        metric: 'maxLessons',
      });

      expect(
        db.prepare("SELECT COUNT(*) AS n FROM collections WHERE id = 'new-collection'").get(),
      ).toEqual({ n: 0 });
      expect(db.prepare("SELECT COUNT(*) AS n FROM lessons WHERE id = 'new-lesson'").get()).toEqual(
        {
          n: 0,
        },
      );
      expect(db.prepare('SELECT COUNT(*) AS n FROM knownWords').get()).toEqual({ n: 0 });
    } finally {
      restoreEngine();
    }
  });

  test('restores a free library book without counting its lessons', async () => {
    process.env.LIBRARY_CONTENT_ROOT = path.resolve(
      import.meta.dir,
      '../test-fixtures/library-content',
    );
    seedCollection('at-cap');
    seedLesson('lesson-at-cap', 'at-cap');
    const restoreEngine = installLimitedEngine();
    try {
      const book = loadLibraryBook('es', 'cuento-corto')!;
      const response = await importData({
        lessons: book.lessons.map((lesson, sortOrder) => ({
          id: libraryLessonIdFor('es', 'cuento-corto', lesson.sourceFile),
          collectionId: 'at-cap',
          title: lesson.title,
          textContent: lesson.markdown,
          sortOrder,
          language: 'es',
        })),
      });
      expect(response.status).toBe(200);
      expect(
        db.prepare("SELECT COUNT(*) AS n FROM lessons WHERE id LIKE 'library-%'").get(),
      ).toEqual({ n: 2 });
    } finally {
      restoreEngine();
      delete process.env.LIBRARY_CONTENT_ROOT;
    }
  });

  test('allows same-id updates for a downgraded account already above its caps', async () => {
    seedCollection('c1');
    seedCollection('c2');
    seedLesson('l1', 'c1');
    seedLesson('l2', 'c2');
    const restoreEngine = installLimitedEngine();

    try {
      const response = await importData({
        collections: [
          { id: 'c1', title: 'Updated 1' },
          { id: 'c2', title: 'Updated 2' },
        ],
        lessons: [
          { id: 'l1', collectionId: 'c1', title: 'Updated L1', textContent: 'new one' },
          { id: 'l2', collectionId: 'c2', title: 'Updated L2', textContent: 'new two' },
        ],
      });
      expect(response.status).toBe(200);
      expect(
        db.prepare('SELECT title FROM collections ORDER BY id').all() as Array<{ title: string }>,
      ).toEqual([{ title: 'Updated 1' }, { title: 'Updated 2' }]);
      expect(
        db.prepare('SELECT title FROM lessons ORDER BY id').all() as Array<{ title: string }>,
      ).toEqual([{ title: 'Updated L1' }, { title: 'Updated L2' }]);
    } finally {
      restoreEngine();
    }
  });

  test('repeated legacy-book restores are idempotent at the Free cap', async () => {
    const restoreEngine = installLimitedEngine();
    const payload = {
      books: [
        {
          id: 'legacy-book',
          title: 'Old backup',
          textContent: 'een twee drie',
          createdAt: TS,
          lastReadAt: TS,
        },
      ],
      vocab: [{ id: 'legacy-word', text: 'huis', state: 'known', bookId: 'legacy-book' }],
    };

    try {
      expect((await importData(payload)).status).toBe(200);
      const firstLesson = db.prepare('SELECT id FROM lessons').get() as { id: string };
      expect((await importData(payload)).status).toBe(200);
      expect(db.prepare('SELECT COUNT(*) AS n FROM collections').get()).toEqual({ n: 1 });
      expect(db.prepare('SELECT COUNT(*) AS n FROM lessons').get()).toEqual({ n: 1 });
      expect(db.prepare('SELECT id FROM lessons').get()).toEqual(firstLesson);
      expect(db.prepare("SELECT bookId FROM vocab WHERE id = 'legacy-word'").get()).toEqual({
        bookId: firstLesson.id,
      });
    } finally {
      restoreEngine();
    }
  });

  test('applies the 128 MiB envelope only to Free restores', async () => {
    const restoreEngine = installLimitedEngine();
    try {
      const oversizedFree = await app.request('/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(MAX_RESTORE_BODY_BYTES + 1),
        },
        body: '{}',
      });
      expect(oversizedFree.status).toBe(413);
      expect(await oversizedFree.json()).toEqual({
        error: 'Backup is too large for this plan (max 128 MiB)',
      });
    } finally {
      restoreEngine();
    }

    const restorePaidEngine = installLimitedEngine('cloud');
    try {
      const sameSizePaid = await app.request('/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(MAX_RESTORE_BODY_BYTES + 1),
        },
        body: '{}',
      });
      expect(sameSizePaid.status).toBe(200);
    } finally {
      restorePaidEngine();
    }

    const sameSizeSelfHosted = await app.request('/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': String(MAX_RESTORE_BODY_BYTES + 1),
      },
      body: '{}',
    });
    expect(sameSizeSelfHosted.status).toBe(200);

    const oversizedUnlimited = await app.request('/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': String(MAX_NON_FREE_RESTORE_BODY_BYTES + 1),
      },
      body: '{}',
    });
    expect(oversizedUnlimited.status).toBe(413);
  });

  test('rejects excessive row arrays before looping', async () => {
    const excessiveRows = await importData({ lessons: Array.from({ length: 25_001 }, () => ({})) });
    expect(excessiveRows.status).toBe(400);
    expect(await excessiveRows.json()).toMatchObject({
      error: 'lessons exceeds the restore limit of 25000 rows',
    });
    expect(db.prepare('SELECT COUNT(*) AS n FROM lessons').get()).toEqual({ n: 0 });
  });

  test('admits only one restore process-wide', () => {
    const limiter = new RestoreInFlightLimiter(1);
    const first = limiter.acquire('one');
    const duplicate = limiter.acquire('one');
    const globalOverflow = limiter.acquire('two');

    expect(first.allowed).toBe(true);
    expect(duplicate).toEqual({ allowed: false, reason: 'user' });
    expect(globalOverflow).toEqual({ allowed: false, reason: 'global' });

    if (first.allowed) first.release();
    const afterRelease = limiter.acquire('two');
    expect(afterRelease.allowed).toBe(true);
    if (afterRelease.allowed) afterRelease.release();
  });
});

describe('accepted dictionary export tenancy', () => {
  beforeEach(reset);
  afterEach(reset);

  test('exports only the requested tenant', async () => {
    const now = TS;
    for (const [userId, gloss] of [
      ['local', 'mine'],
      ['other-user', 'theirs'],
    ] as const) {
      db.prepare(
        `INSERT INTO cached_entries
          (userId, word, language, createdAt, updatedAt) VALUES (?, 'zzprivate', 'af', ?, ?)`,
      ).run(userId, now, now);
      db.prepare(
        `INSERT INTO cached_senses
          (userId, word, language, pos, gloss, sort_order) VALUES (?, 'zzprivate', 'af', 'noun', ?, 0)`,
      ).run(userId, gloss);
    }

    const exported = (await (await app.request('/')).json()) as {
      acceptedDictionaryEntries: Array<{ senses: Array<{ gloss: string }> }>;
    };
    expect(exported.acceptedDictionaryEntries).toHaveLength(1);
    expect(exported.acceptedDictionaryEntries[0].senses[0].gloss).toBe('mine');
  });

  test('sanitizes legacy oversized cache metadata into a restore-ready takeout', async () => {
    db.prepare(
      `INSERT INTO cached_entries
        (userId, word, language, sourceSentence, createdAt, updatedAt)
       VALUES ('local', 'zzlegacy', 'af', ?, ?, ?)`,
    ).run('s'.repeat(2_001), TS, TS);
    db.prepare(
      `INSERT INTO cached_senses
        (userId, word, language, pos, gloss, sort_order)
       VALUES ('local', 'zzlegacy', 'af', 'noun', ?, 0)`,
    ).run('g'.repeat(513));

    const exported = (await (await app.request('/')).json()) as {
      acceptedDictionaryEntries: CacheAcceptedInput[];
    };
    expect(exported.acceptedDictionaryEntries).toHaveLength(1);
    expect(exported.acceptedDictionaryEntries[0].senses[0].gloss).toHaveLength(512);
    expect(exported.acceptedDictionaryEntries[0].sourceSentence).toHaveLength(2_000);

    db.prepare('DELETE FROM cached_entries WHERE userId = ?').run('local');
    const restored = await importData(exported);
    expect(restored.status).toBe(200);
    expect(
      db
        .prepare('SELECT sourceSentence FROM cached_entries WHERE userId = ? AND word = ?')
        .get('local', 'zzlegacy'),
    ).toEqual({ sourceSentence: 's'.repeat(2_000) });
  });
});

describe('export/restore — takeout privacy', () => {
  const clearKeys = () =>
    db
      .prepare(
        "DELETE FROM settings WHERE userId = 'local' AND key IN ('anthropicApiKey', 'openaiUrl', 'enabledLanguages', 'targetLanguage', 'timezone')",
      )
      .run();
  beforeEach(clearKeys);
  afterEach(clearKeys);

  test('exports only safe portable preferences, never credentials or endpoint URLs', async () => {
    db.prepare(
      "INSERT OR REPLACE INTO settings (userId, key, value) VALUES ('local', 'anthropicApiKey', ?)",
    ).run(JSON.stringify('sk-ant-live-secret'));
    db.prepare(
      "INSERT OR REPLACE INTO settings (userId, key, value) VALUES ('local', 'openaiUrl', ?)",
    ).run(JSON.stringify('https://reader:url-secret@example.com/v1'));
    db.prepare(
      "INSERT OR REPLACE INTO settings (userId, key, value) VALUES ('local', 'targetLanguage', ?)",
    ).run(JSON.stringify('de'));
    // Written here, not left to whatever an earlier test opted this account
    // into: every targetLanguage write persists a list (#442), and the takeout
    // carries it.
    db.prepare(
      "INSERT OR REPLACE INTO settings (userId, key, value) VALUES ('local', 'enabledLanguages', ?)",
    ).run(JSON.stringify(['af', 'de']));
    db.prepare(
      "INSERT OR REPLACE INTO settings (userId, key, value) VALUES ('local', 'timezone', ?)",
    ).run(JSON.stringify('Australia/Sydney'));

    const res = await app.request('/');
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(raw).not.toContain('sk-ant-live-secret');
    expect(raw).not.toContain('url-secret');
    expect(raw).not.toContain('anthropicApiKey');
    expect(raw).not.toContain('openaiUrl');

    const data = JSON.parse(raw) as { settings: { key: string; value: string }[] };
    expect(data.settings).toEqual([
      { key: 'enabledLanguages', value: JSON.stringify(['af', 'de']) },
      { key: 'targetLanguage', value: JSON.stringify('de') },
      { key: 'timezone', value: JSON.stringify('Australia/Sydney') },
    ]);
  });

  test('field allowlists keep one tenant and exclude non-learning tables', () => {
    const owner = 'takeout-owner';
    const victim = 'takeout-victim';
    const cleanup = () => {
      for (const table of [
        'chat_messages',
        'api_tokens',
        'user_provider_credentials',
        'settings',
        'collections',
      ]) {
        db.prepare(`DELETE FROM ${table} WHERE userId IN (?, ?)`).run(owner, victim);
      }
    };

    cleanup();
    try {
      db.prepare(
        `INSERT INTO collections
          (userId, id, title, author, language, createdAt, lastReadAt)
         VALUES (?, 'same-id', ?, 'Owner', 'de', ?, ?),
                (?, 'same-id', 'victim-private-title', 'Victim', 'de', ?, ?)`,
      ).run(owner, 'owner-private-title', TS, TS, victim, TS, TS);
      db.prepare(
        `INSERT INTO settings (userId, key, value)
         VALUES (?, 'targetLanguage', '"de"'),
                (?, 'enabledLanguages', '["de"]'),
                (?, 'openaiUrl', '"https://reader:url-secret@example.com/v1"')`,
      ).run(owner, owner, owner);
      db.prepare(
        `INSERT INTO user_provider_credentials
          (userId, provider, ciphertext, model, createdAt, updatedAt)
         VALUES (?, 'openrouter', 'encrypted-provider-secret', 'model', ?, ?)`,
      ).run(owner, TS, TS);
      db.prepare(
        `INSERT INTO api_tokens
          (userId, id, name, tokenHash, scopes, createdAt)
         VALUES (?, 'takeout-token', 'private token', 'private-token-hash', '["data:export"]', ?)`,
      ).run(owner, TS);
      db.prepare(
        `INSERT INTO chat_messages
          (userId, id, role, content, language, createdAt)
         VALUES (?, 'takeout-chat', 'user', 'private-chat-content', 'de', ?)`,
      ).run(owner, TS);

      const takeout = buildUserExport(owner);
      const raw = JSON.stringify(takeout);
      expect(takeout.collections).toEqual([
        expect.objectContaining({ id: 'same-id', title: 'owner-private-title' }),
      ]);
      expect(takeout.settings).toEqual([
        { key: 'enabledLanguages', value: '["de"]' },
        { key: 'targetLanguage', value: '"de"' },
      ]);
      expect(raw).not.toContain(owner);
      expect(raw).not.toContain('victim-private-title');
      expect(raw).not.toContain('url-secret');
      expect(raw).not.toContain('encrypted-provider-secret');
      expect(raw).not.toContain('private-token-hash');
      expect(raw).not.toContain('private-chat-content');
      expect(takeout).not.toHaveProperty('chatMessages');
      expect(takeout).not.toHaveProperty('apiTokens');
      expect(takeout).not.toHaveProperty('providerCredentials');
    } finally {
      cleanup();
    }
  });

  test('restore still skips the legacy redaction sentinel', async () => {
    db.prepare(
      "INSERT OR REPLACE INTO settings (userId, key, value) VALUES ('local', 'anthropicApiKey', ?)",
    ).run(JSON.stringify('sk-ant-real'));

    const res = await importData({
      settings: [
        { key: 'anthropicApiKey', value: '__REDACTED__' },
        { key: 'timezone', value: JSON.stringify('Europe/Berlin') },
      ],
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { imported: { settings: number } };
    // The sentinel row is skipped; only the real setting counts as imported.
    expect(body.imported.settings).toBe(1);

    const key = db
      .prepare("SELECT value FROM settings WHERE userId = 'local' AND key = 'anthropicApiKey'")
      .get() as { value: string };
    expect(key.value).toBe(JSON.stringify('sk-ant-real'));
    const tz = db
      .prepare("SELECT value FROM settings WHERE userId = 'local' AND key = 'timezone'")
      .get() as {
      value: string;
    };
    expect(tz.value).toBe(JSON.stringify('Europe/Berlin'));
  });
});

describe('export/restore — learner profile and onboarding history (#331)', () => {
  beforeEach(reset);
  afterEach(reset);

  test('round-trips multilingual profiles, progress, and idempotency metadata', async () => {
    db.prepare(
      `INSERT INTO learner_profiles
         (userId, language, approximateLevel, interests, dailyMinutes, createdAt, updatedAt)
       VALUES ('local', 'es', 'beginner', '["culture"]', 15, ?, ?),
              ('local', 'de', 'advanced', '["literature"]', 20, ?, ?)`,
    ).run(TS, TS, TS, TS);
    db.prepare(
      `INSERT INTO onboarding_progress
         (userId, status, currentStep, language, startedAt, updatedAt)
       VALUES ('local', 'in_progress', 'practice', 'es', ?, ?)`,
    ).run(TS, TS);
    db.prepare(
      `INSERT INTO learner_events
         (userId, id, eventType, language, properties, idempotencyKey, occurredAt)
       VALUES ('local', 'event-1', 'reader.term_looked_up', 'es', '{"term":"hola"}', 'lookup-1', ?)`,
    ).run(TS);

    const backup = (await (await app.request('/')).json()) as {
      learnerProfiles: unknown[];
      onboardingProgress: unknown[];
      learnerEvents: unknown[];
    };
    expect(backup.learnerProfiles).toHaveLength(2);
    expect(backup.onboardingProgress).toHaveLength(1);
    expect(backup.learnerEvents).toHaveLength(1);

    reset();
    const restored = await importData(backup);
    expect(restored.status).toBe(200);
    expect(
      ((await restored.json()) as { imported: Record<string, number> }).imported,
    ).toMatchObject({
      learnerProfiles: 2,
      onboardingProgress: 1,
      learnerEvents: 1,
    });
    expect(
      db
        .prepare(
          "SELECT approximateLevel FROM learner_profiles WHERE userId = 'local' AND language = 'de'",
        )
        .get(),
    ).toEqual({ approximateLevel: 'advanced' });
    expect(
      db
        .prepare(
          "SELECT idempotencyKey FROM learner_events WHERE userId = 'local' AND id = 'event-1'",
        )
        .get(),
    ).toEqual({ idempotencyKey: 'lookup-1' });
  });
});

describe('export/restore — word cards and review log', () => {
  beforeEach(reset);
  afterEach(reset);

  function seedWordReview() {
    db.prepare(
      `INSERT INTO vocab (userId, id, text, type, sentence, translation, state, stateUpdatedAt, language, createdAt)
       VALUES ('local', 'voc-maison', 'Maison', 'word', 'La maison est grande.', 'The house is big.', 'level2', ?, 'fr', ?)`,
    ).run(TS, TS);
    db.prepare(
      `INSERT INTO wordCards
         (userId, id, language, wordKey, vocabId, type, state, due, stability, difficulty,
          elapsedDays, scheduledDays, learningSteps, reps, lapses, lastReview, retiredAt,
          introducedAt, lastSentenceKey, lastSyncedAt, modelVersion, configVersion, createdAt, updatedAt)
       VALUES ('local', 'card-maison', 'fr', 'maison', 'voc-maison', 'word', 'review',
               '2026-01-11T00:00:00.000Z', 10.5, 4.25, 3, 10, 0, 4, 1, ?, NULL, ?,
               'library:fr:1:2', ?, 'FSRS-6', 1, ?, ?)`,
    ).run(TS, TS, TS, TS, TS);
    db.prepare(
      `INSERT INTO wordReviewLog
         (userId, eventId, cardId, language, roundId, rating, rawAnswer, questionType, wasRequeue,
          prevState, prevDue, prevStability, prevDifficulty, prevElapsedDays, prevScheduledDays,
          prevLearningSteps, prevReps, prevLapses, prevLastReview, undoneAt, modelVersion,
          configVersion, source, reviewedAt)
       VALUES ('local', 'event-1', 'card-maison', 'fr', 'round-1', 'again', 'wrong', 'choose_meaning', 1,
               'learning', ?, 2.5, 5, 1, 0, 1, 3, 0, ?, ?, 'FSRS-6', 1, 'practice', ?)`,
    ).run(TS, TS, TS, TS);
  }

  test('round-trips word cards and review-log rows with every column', async () => {
    seedWordReview();
    const cardBefore = db.prepare("SELECT * FROM wordCards WHERE id = 'card-maison'").get();
    const logBefore = db.prepare("SELECT * FROM wordReviewLog WHERE eventId = 'event-1'").get();

    const backup = (await (await app.request('/')).json()) as {
      wordCards: Record<string, unknown>[];
      wordReviewLog: Record<string, unknown>[];
    };
    expect(backup.wordCards).toHaveLength(1);
    expect(backup.wordReviewLog).toHaveLength(1);
    expect(backup.wordCards[0]).not.toHaveProperty('userId');
    expect(backup).not.toHaveProperty('reviewRounds');

    reset();
    const restored = await importData(backup);
    expect(restored.status).toBe(200);
    expect(
      ((await restored.json()) as { imported: Record<string, number> }).imported,
    ).toMatchObject({ vocab: 1, wordCards: 1, wordReviewLog: 1 });
    expect(db.prepare("SELECT * FROM wordCards WHERE id = 'card-maison'").get()).toEqual(
      cardBefore,
    );
    expect(db.prepare("SELECT * FROM wordReviewLog WHERE eventId = 'event-1'").get()).toEqual(
      logBefore,
    );
  });

  test('a restore rejects invalid word-review rows with a 400', async () => {
    seedWordReview();
    const backup = (await (await app.request('/')).json()) as {
      wordCards: Record<string, unknown>[];
      wordReviewLog: Record<string, unknown>[];
    };
    const cases: [string, (b: typeof backup) => void, string][] = [
      ['rating', (b) => (b.wordReviewLog[0].rating = 'x'), 'wordReviewLog.rating is invalid'],
      [
        'rawAnswer',
        (b) => (b.wordReviewLog[0].rawAnswer = 'x'),
        'wordReviewLog.rawAnswer is invalid',
      ],
      [
        'prevState',
        (b) => (b.wordReviewLog[0].prevState = 'x'),
        'wordReviewLog.prevState is invalid',
      ],
      ['card state', (b) => (b.wordCards[0].state = 'x'), 'wordCards.state is invalid'],
      [
        'card type',
        (b) => (b.wordCards[0].type = 'sentence'),
        "wordCards.type must be 'word' or 'phrase'",
      ],
      ['empty word key', (b) => (b.wordCards[0].wordKey = ''), 'wordCards.wordKey must be'],
      [
        'long word key',
        (b) => (b.wordCards[0].wordKey = 'a'.repeat(257)),
        'wordCards.wordKey must be',
      ],
    ];
    for (const [, mutate, message] of cases) {
      const copy = structuredClone(backup);
      mutate(copy);
      reset();
      const response = await importData(copy);
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: string }).error).toContain(message);
    }
  });

  test('a restore without word-review arrays leaves both tables empty', async () => {
    seedWordReview();
    const backup = (await (await app.request('/')).json()) as Record<string, unknown>;
    delete backup.wordCards;
    delete backup.wordReviewLog;

    reset();
    const restored = await importData(backup);
    expect(restored.status).toBe(200);
    expect(db.prepare('SELECT COUNT(*) AS n FROM vocab').get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM wordReviewLog').get()).toEqual({ n: 0 });
  });

  test('a restore without word-review arrays creates one card per saved word', async () => {
    seedWordReview();
    const backup = (await (await app.request('/')).json()) as Record<string, unknown>;
    delete backup.wordCards;
    delete backup.wordReviewLog;
    const vocab = backup.vocab as Record<string, unknown>[];
    vocab.push(
      { ...vocab[0], id: 'voc-maison-2', text: 'maison' },
      {
        ...vocab[0],
        id: 'voc-known',
        text: 'chat',
        state: 'known',
      },
    );

    reset();
    expect((await importData(backup)).status).toBe(200);
    expect(db.prepare('SELECT wordKey, state, stability FROM wordCards').all()).toEqual([
      { wordKey: 'maison', state: 'review', stability: 2 },
    ]);

    expect((await importData(backup)).status).toBe(200);
    expect(db.prepare('SELECT COUNT(*) AS n FROM wordCards').get()).toEqual({ n: 1 });
  });

  test('a restored Mastered card stays active when its known state comes back', async () => {
    seedWordReview();
    db.prepare("UPDATE vocab SET state = 'known'").run();
    db.prepare('UPDATE wordCards SET stability = 40').run();
    const backup = (await (await app.request('/')).json()) as Record<string, unknown>;

    reset();
    expect((await importData(backup)).status).toBe(200);
    expect(db.prepare('SELECT retiredAt, stability FROM wordCards').get()).toEqual({
      retiredAt: null,
      stability: 40,
    });
  });
});

describe('vocab phraseDetails and translationSource export/restore (U2)', () => {
  beforeEach(reset);
  afterEach(reset);

  test('round-trips phraseDetails as raw JSON string and translationSource cleanly', async () => {
    const details = {
      literalBreakdown: 'tomar — take; pelo — hair',
      idiomaticMeaning: 'to pull someone’s leg',
      usageNotes: 'Very common in Spain and Latin America',
      register: 'colloquial',
    };
    const res = await importData({
      vocab: [
        {
          id: 'p-rt',
          text: 'tomar el pelo',
          type: 'phrase',
          sentence: 'Me estás tomando el pelo.',
          translation: 'you are pulling my leg',
          translationLang: 'en',
          translationSource: 'ai_phrase',
          phraseDetails: details,
          state: 'level2',
          language: 'es',
        },
        {
          id: 'w-rt',
          text: 'banco',
          type: 'word',
          sentence: 'Me senté en el banco.',
          translation: 'bench',
          translationLang: 'en',
          translationSource: 'ai_context',
          state: 'level1',
          language: 'es',
        },
      ],
    });
    expect(res.status).toBe(200);

    const exported = (await (await app.request('/')).json()) as {
      vocab: Array<{
        id: string;
        phraseDetails: string | null;
        translationSource: string | null;
      }>;
    };
    const exportedPhrase = exported.vocab.find((v) => v.id === 'p-rt');
    const exportedWord = exported.vocab.find((v) => v.id === 'w-rt');
    expect(exportedPhrase?.translationSource).toBe('ai_phrase');
    expect(typeof exportedPhrase?.phraseDetails).toBe('string');
    expect(JSON.parse(exportedPhrase!.phraseDetails!)).toEqual(details);
    expect(exportedWord?.translationSource).toBe('ai_context');
    expect(exportedWord?.phraseDetails).toBeNull();

    // Restore from exported JSON string shape and confirm identical round-trip.
    reset();
    expect((await importData(exported)).status).toBe(200);
    const reexported = (await (await app.request('/')).json()) as typeof exported;
    expect(reexported.vocab.find((v) => v.id === 'p-rt')).toEqual(exportedPhrase);
    expect(reexported.vocab.find((v) => v.id === 'w-rt')).toEqual(exportedWord);
  });

  test('rejects malformed backup phraseDetails or translationSource before any writes', async () => {
    const invalidPayloads = [
      {
        collections: [{ id: 'c-atomic', title: 'No write' }],
        vocab: [{ id: 'v1', text: 'a b', phraseDetails: '{bad json' }],
      },
      {
        collections: [{ id: 'c-atomic', title: 'No write' }],
        vocab: [{ id: 'v1', text: 'a b', phraseDetails: JSON.stringify({ rogue: 'x' }) }],
      },
      {
        collections: [{ id: 'c-atomic', title: 'No write' }],
        vocab: [
          { id: 'v1', text: 'a b', phraseDetails: JSON.stringify({ register: 'not-a-register' }) },
        ],
      },
      {
        collections: [{ id: 'c-atomic', title: 'No write' }],
        vocab: [
          { id: 'v1', text: 'a b', phraseDetails: JSON.stringify({ usageNotes: 'x'.repeat(513) }) },
        ],
      },
      {
        collections: [{ id: 'c-atomic', title: 'No write' }],
        vocab: [{ id: 'v1', text: 'gato', translationSource: 'unknown_source' }],
      },
    ];

    for (const payload of invalidPayloads) {
      const response = await importData(payload);
      expect(response.status).toBe(400);
      expect(db.prepare('SELECT COUNT(*) AS n FROM collections').get()).toEqual({ n: 0 });
      expect(db.prepare('SELECT COUNT(*) AS n FROM vocab').get()).toEqual({ n: 0 });
    }
  });

  test('accounts serialized phraseDetails bytes in vocabBefore and maxVocabTextBytesTotal', async () => {
    const tightVocabLimits: PlanLimits = {
      ...LIMITED,
      maxVocabEntries: 10,
      maxVocabEntryBytes: 120,
      maxVocabTextBytesTotal: 120,
    };
    const restoreEngine = setEntitlementsEngineForTests(
      makeEntitlements({
        enforced: true,
        freeTierEnabled: true,
        exemptEmails: new Set(),
        prices: [],
        planLimits: {
          free: tightVocabLimits,
          cloud: tightVocabLimits,
          plus: tightVocabLimits,
          max: tightVocabLimits,
        },
        resolveEmail: () => null,
        isByok: () => false,
        compedPlan: () => null,
        now: () => new Date('2026-07-15T12:00:00Z'),
      }),
    );

    try {
      // Seed a vocab row whose text + sentence + translation + serialized phraseDetails fits <= 120 bytes
      const initialDetails = { idiomaticMeaning: 'x'.repeat(50) };
      const first = await importData({
        vocab: [
          {
            id: 'v-cap',
            text: 'a b',
            type: 'phrase',
            sentence: 'a b',
            translation: 'ab',
            phraseDetails: initialDetails,
            language: 'es',
          },
        ],
      });
      expect(first.status).toBe(200);

      // Re-importing the exact same row (zero net growth) must succeed because vocabBefore counts phraseDetails
      const replay = await importData({
        vocab: [
          {
            id: 'v-cap',
            text: 'a b',
            type: 'phrase',
            sentence: 'a b',
            translation: 'ab',
            phraseDetails: initialDetails,
            language: 'es',
          },
        ],
      });
      expect(replay.status).toBe(200);

      // Growing phraseDetails past the 120-byte ceiling must be blocked with 429
      const oversized = await importData({
        vocab: [
          {
            id: 'v-cap',
            text: 'a b',
            type: 'phrase',
            sentence: 'a b',
            translation: 'ab',
            phraseDetails: { idiomaticMeaning: 'x'.repeat(100) },
            language: 'es',
          },
        ],
      });
      expect(oversized.status).toBe(429);
      expect(await oversized.json()).toMatchObject({
        error: 'plan_limit',
        metric: 'maxVocabEntryBytes',
      });
    } finally {
      restoreEngine();
    }
  });
});
