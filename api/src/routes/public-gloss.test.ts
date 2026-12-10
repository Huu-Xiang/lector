import { Database } from 'bun:sqlite';
import { beforeEach, describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import { makePublicGlossRoutes } from './public-gloss';
import { makeSessionMiddleware } from '../lib/session';
import { makeBillingMiddleware } from '../lib/billing';
import { InMemorySearchBurstLimiter } from '../lib/rate-limit';
import type { LibraryBook } from '../lib/library-content';
import type { ExpandedDictionaryEntry } from '../lib/dictionary-db';
import type { AuthEngine } from '../lib/accounts';

function makeTestDb(): Database {
  const database = new Database(':memory:');
  database.run(`
    CREATE TABLE public_chapter_gloss_cache (
      language TEXT NOT NULL,
      slug TEXT NOT NULL,
      targetLocale TEXT NOT NULL,
      kind TEXT NOT NULL,
      normalizedText TEXT NOT NULL,
      payload TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      PRIMARY KEY (language, slug, targetLocale, kind, normalizedText)
    );
  `);
  return database;
}

const SAMPLE_BOOK: LibraryBook = {
  slug: 'le-petit-prince',
  title: 'Le Petit Prince',
  author: 'Antoine de Saint-Exupéry',
  level: 'B1',
  category: 'novel',
  wordCount: 1500,
  lessonCount: 1,
  sourceName: 'Public Domain',
  sourceUrl: 'https://example.test',
  license: 'Public Domain',
  titles: {},
  blurbs: {},
  cover: null,
  lessons: [
    {
      sourceFile: '01.md',
      title: 'Chapitre 1',
      markdown:
        "On ne voit bien qu'avec le cœur. L'essentiel est invisible pour les yeux. Bonne nuit, petit prince.",
    },
  ],
};

describe('POST /api/public-gloss', () => {
  let database: Database;

  beforeEach(() => {
    database = makeTestDb();
  });

  test('uses local dictionary fast-path for English target without calling AI', async () => {
    let aiCalls = 0;
    const app = makePublicGlossRoutes({
      database,
      loadBook: (lang, slug) => (lang === 'fr' && slug === 'le-petit-prince' ? SAMPLE_BOOK : null),
      lookupEntry: (_u, word): ExpandedDictionaryEntry | null =>
        word.toLowerCase() === 'invisible'
          ? {
              word: 'invisible',
              lemmaInfo: { stem: 'invisible', label: 'lemma' },
              ipa: '/ɛ̃.vi.zibl/',
              senses: [{ partOfSpeech: 'adj.', gloss: 'invisible; unseen' }],
              source: 'dict',
            }
          : null,
      provider: () => {
        aiCalls++;
        throw new Error('AI should not be called');
      },
    });

    const res = await app.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        language: 'fr',
        slug: 'le-petit-prince',
        text: 'invisible',
        type: 'word',
        targetLocale: 'en',
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.source).toBe('dictionary');
    expect(body.meaning).toBe('invisible; unseen');
    expect(body.phonetic).toBe('/ɛ̃.vi.zibl/');
    expect(aiCalls).toBe(0);
  });

  test('calls AI for phrase lookup and serves second identical request from SQLite cache', async () => {
    let aiCalls = 0;
    const app = makePublicGlossRoutes({
      database,
      loadBook: (lang, slug) => (lang === 'fr' && slug === 'le-petit-prince' ? SAMPLE_BOOK : null),
      lookupEntry: () => null,
      provider: () => ({ name: 'mock', model: 'mock', complete: async () => '' }) as never,
      complete: (async () => {
        aiCalls++;
        return {
          meaning: '只有用心才能看得清',
          literalBreakdown: 'on ne voit bien (人看清) + qu’avec le cœur (唯有用心)',
          note: 'ne ... que 表示“仅仅、只有”。',
        };
      }) as never,
    });

    const payload = {
      language: 'fr',
      slug: 'le-petit-prince',
      text: "On ne voit bien qu'avec le cœur",
      sentence: "On ne voit bien qu'avec le cœur.",
      type: 'phrase',
      targetLocale: 'zh-CN',
    };

    const first = await app.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    expect(first.status).toBe(200);
    const firstJson = (await first.json()) as Record<string, unknown>;
    expect(firstJson.source).toBe('ai');
    expect(firstJson.meaning).toBe('只有用心才能看得清');
    expect(firstJson.cached).toBeUndefined();
    expect(aiCalls).toBe(1);

    const second = await app.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    expect(second.status).toBe(200);
    const secondJson = (await second.json()) as Record<string, unknown>;
    expect(secondJson.cached).toBe(true);
    expect(secondJson.meaning).toBe('只有用心才能看得清');
    expect(aiCalls).toBe(1);
  });

  test('rejects arbitrary text not present in chapter 1 and 404s on unknown slug', async () => {
    const app = makePublicGlossRoutes({
      database,
      loadBook: (lang, slug) => (lang === 'fr' && slug === 'le-petit-prince' ? SAMPLE_BOOK : null),
    });

    const notInChapter = await app.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        language: 'fr',
        slug: 'le-petit-prince',
        text: 'unrelated prompt injection',
        type: 'phrase',
        targetLocale: 'en',
      }),
    });
    expect(notInChapter.status).toBe(400);
    expect(await notInChapter.json()).toEqual({ error: 'text_not_in_chapter' });

    const missingBook = await app.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        language: 'fr',
        slug: 'unknown-book',
        text: 'invisible',
        type: 'word',
        targetLocale: 'en',
      }),
    });
    expect(missingBook.status).toBe(404);
  });

  test('returns 429 with dictionary fallback when per-IP AI budget is exhausted', async () => {
    const app = makePublicGlossRoutes({
      database,
      loadBook: (lang, slug) => (lang === 'fr' && slug === 'le-petit-prince' ? SAMPLE_BOOK : null),
      lookupEntry: (_u, word): ExpandedDictionaryEntry | null =>
        word.toLowerCase() === 'yeux'
          ? {
              word: 'yeux',
              lemmaInfo: { stem: 'œil', label: 'plural' },
              senses: [{ partOfSpeech: 'n.m.pl.', gloss: 'eyes' }],
              source: 'dict',
            }
          : null,
      aiLimiter: new InMemorySearchBurstLimiter({ windowMs: 60_000, userPerWindow: 0 }),
    });

    const res = await app.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.9' },
      body: JSON.stringify({
        language: 'fr',
        slug: 'le-petit-prince',
        text: 'yeux',
        type: 'word',
        targetLocale: 'zh-CN',
      }),
    });

    expect(res.status).toBe(429);
    const body = (await res.json()) as { error: string; fallback?: { meaning: string } };
    expect(body.error).toBe('rate_limited');
    expect(body.fallback?.meaning).toBe('eyes');
  });

  test('cloud session and billing middlewares allow anonymous POST /api/public-gloss', async () => {
    const app = new Hono();
    app.use(
      '/api/*',
      makeSessionMiddleware(true, () => ({ api: { getSession: async () => null } }) as AuthEngine),
    );
    app.use(
      '/api/*',
      makeBillingMiddleware({
        enforced: true,
        freeTierEnabled: false,
        exemptEmails: new Set(),
      }),
    );
    app.route(
      '/api/public-gloss',
      makePublicGlossRoutes({
        database,
        loadBook: (lang, slug) =>
          lang === 'fr' && slug === 'le-petit-prince' ? SAMPLE_BOOK : null,
        lookupEntry: () => ({
          word: 'cœur',
          senses: [{ partOfSpeech: 'n.', gloss: 'heart' }],
          source: 'dict',
        }),
      }),
    );

    const res = await app.request('/api/public-gloss', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        language: 'fr',
        slug: 'le-petit-prince',
        text: 'cœur',
        type: 'word',
        targetLocale: 'en',
      }),
    });
    expect(res.status).toBe(200);
  });
});
