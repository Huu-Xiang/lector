import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Database } from 'bun:sqlite';
import { db as defaultDb } from '../db';
import { getLanguageConfig, isValidLanguageCode, type LanguageCode } from '../lib/languages';
import { loadLibraryBook, type LibraryBook } from '../lib/library-content';
import { lookupWord, type ExpandedDictionaryEntry } from '../lib/dictionary-db';
import { LOCAL_USER_ID } from '../lib/user';
import { completeJson, getProvider, type LLMProvider } from '../lib/llm';
import { InMemorySearchBurstLimiter, type SearchBurstLimiter } from '../lib/rate-limit';

const MAX_BODY_BYTES = 4 * 1024;
const MAX_TEXT_CHARS = 160;
const MAX_SENTENCE_CHARS = 600;
const SUPPORTED_LOCALES: Record<string, string> = {
  en: 'English',
  'zh-CN': 'Simplified Chinese',
  'zh-TW': 'Traditional Chinese',
  ja: 'Japanese',
  ko: 'Korean',
  ru: 'Russian',
};

export interface PublicGlossResult {
  kind: 'word' | 'phrase';
  text: string;
  meaning: string;
  pos?: string;
  phonetic?: string;
  lemma?: string;
  note?: string;
  literalBreakdown?: string;
  senses?: Array<{ pos?: string; gloss: string }>;
  source: 'dictionary' | 'ai';
  cached?: boolean;
}

export interface PublicGlossDeps {
  database?: Database;
  loadBook?: (language: LanguageCode, slug: string) => LibraryBook | null;
  lookupEntry?: (
    userId: string,
    word: string,
    language: string,
  ) => ExpandedDictionaryEntry | null | undefined;
  provider?: () => LLMProvider;
  complete?: typeof completeJson;
  allLimiter?: SearchBurstLimiter;
  aiLimiter?: SearchBurstLimiter;
}

const defaultAllLimiter = new InMemorySearchBurstLimiter({
  windowMs: 60 * 60 * 1000,
  userPerWindow: 120,
});
const defaultAiLimiter = new InMemorySearchBurstLimiter({
  windowMs: 60 * 60 * 1000,
  userPerWindow: 25,
});

function stripMarkdownForMatch(md: string): string {
  return md
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*_>#~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeForChapterMatch(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[^\p{L}\p{N}\s'-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function resolveTargetLocale(raw: unknown): string {
  if (typeof raw !== 'string') return 'en';
  const trimmed = raw.trim();
  if (trimmed in SUPPORTED_LOCALES) return trimmed;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('zh-tw') || lower.startsWith('zh-hant')) return 'zh-TW';
  if (lower.startsWith('zh')) return 'zh-CN';
  if (lower.startsWith('ja')) return 'ja';
  if (lower.startsWith('ko')) return 'ko';
  if (lower.startsWith('ru')) return 'ru';
  return 'en';
}

function clientIp(headers: Headers): string {
  const realIp = headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded || 'unknown';
}

function buildDictResult(
  text: string,
  entry: ExpandedDictionaryEntry | null | undefined,
): PublicGlossResult | null {
  if (!entry || !Array.isArray(entry.senses) || entry.senses.length === 0) return null;
  const senses = entry.senses.slice(0, 4).map((s) => ({
    ...(s.partOfSpeech ? { pos: s.partOfSpeech } : {}),
    gloss: s.gloss,
  }));
  const meaning = senses
    .slice(0, 3)
    .map((s) => s.gloss)
    .filter(Boolean)
    .join('; ');
  if (!meaning) return null;
  return {
    kind: 'word',
    text,
    meaning,
    ...(senses[0]?.pos ? { pos: senses[0].pos } : {}),
    ...(entry.ipa ? { phonetic: entry.ipa } : {}),
    ...(entry.lemmaInfo?.stem ? { lemma: entry.lemmaInfo.stem } : {}),
    senses,
    source: 'dictionary',
  };
}

function buildPublicWordPrompt(
  langName: string,
  targetName: string,
  word: string,
  sentence: string,
): string {
  const notEnglish = targetName === 'English' ? '' : ', not in English';
  return `You are a concise ${langName} to ${targetName} learner dictionary.
A visitor clicked the word ${JSON.stringify(word)} while reading a free sample chapter.
Sentence context: ${JSON.stringify(sentence || word)}

Write every value in ${targetName}${notEnglish}. Keep the JSON keys exact:
{"meaning": "concise context-appropriate translation (max 12 words)", "pos": "short part-of-speech label or empty string", "phonetic": "IPA or reading hint if helpful, else empty string", "note": "one short helpful usage/grammar note if needed, else empty string"}`;
}

function buildPublicPhrasePrompt(
  langName: string,
  targetName: string,
  phrase: string,
  sentence: string,
): string {
  const notEnglish = targetName === 'English' ? '' : ', not in English';
  return `You are a concise ${langName} to ${targetName} reading assistant.
A visitor highlighted the phrase ${JSON.stringify(phrase)} while reading a free sample chapter.
Sentence context: ${JSON.stringify(sentence || phrase)}

Write every value in ${targetName}${notEnglish}. Keep the JSON keys exact:
{"meaning": "natural translation of the phrase in this context", "literalBreakdown": "optional brief word-by-word literal hint if idiomatic, else empty string", "note": "one short helpful grammar/nuance note if needed, else empty string"}`;
}

export function makePublicGlossRoutes(deps: PublicGlossDeps = {}) {
  const database = deps.database ?? defaultDb;
  const loadBook = deps.loadBook ?? loadLibraryBook;
  const lookupEntry = deps.lookupEntry ?? lookupWord;
  const getLlmProvider = deps.provider ?? (() => getProvider());
  const runCompleteJson = deps.complete ?? completeJson;
  const allLimiter = deps.allLimiter ?? defaultAllLimiter;
  const aiLimiter = deps.aiLimiter ?? defaultAiLimiter;
  const chapterCache = new Map<string, string>();

  const app = new Hono();

  app.post(
    '/',
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => c.json({ error: 'Request body too large' }, 413),
    }),
    async (c) => {
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json({ error: 'Malformed JSON body' }, 400);
      }
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        return c.json({ error: 'Invalid request payload' }, 400);
      }

      const record = body as Record<string, unknown>;
      const rawLang = typeof record.language === 'string' ? record.language.trim() : '';
      const rawSlug = typeof record.slug === 'string' ? record.slug.trim() : '';
      const rawText =
        typeof record.text === 'string' ? record.text.replace(/\s+/g, ' ').trim() : '';
      const rawSentence =
        typeof record.sentence === 'string'
          ? record.sentence.replace(/\s+/g, ' ').trim().slice(0, MAX_SENTENCE_CHARS)
          : '';
      const kind = record.type === 'phrase' ? 'phrase' : record.type === 'word' ? 'word' : null;
      const targetLocale = resolveTargetLocale(record.targetLocale);

      if (!rawLang || !isValidLanguageCode(rawLang) || !rawSlug || !rawText || !kind) {
        return c.json({ error: 'Invalid lookup parameters' }, 400);
      }
      if (rawText.length > MAX_TEXT_CHARS) {
        return c.json({ error: 'Selected text is too long' }, 400);
      }

      const bookKey = `${rawLang}:${rawSlug}`;
      let normalizedChapter = chapterCache.get(bookKey);
      if (normalizedChapter === undefined) {
        const book = loadBook(rawLang, rawSlug);
        const firstLesson = book?.lessons[0];
        if (!book || !firstLesson) {
          return c.json({ error: 'Book not found' }, 404);
        }
        normalizedChapter = normalizeForChapterMatch(stripMarkdownForMatch(firstLesson.markdown));
        chapterCache.set(bookKey, normalizedChapter);
      }

      const normalizedText = normalizeForChapterMatch(rawText);
      if (!normalizedText || !normalizedChapter.includes(normalizedText)) {
        return c.json({ error: 'text_not_in_chapter' }, 400);
      }

      const ip = clientIp(c.req.raw.headers);
      if (!allLimiter.tryConsume(ip)) {
        return c.json({ error: 'rate_limited', fallback: null }, 429);
      }

      const cachedRow = database
        .prepare(
          'SELECT payload FROM public_chapter_gloss_cache WHERE language = ? AND slug = ? AND targetLocale = ? AND kind = ? AND normalizedText = ?',
        )
        .get(rawLang, rawSlug, targetLocale, kind, normalizedText) as
        | { payload: string }
        | undefined;
      if (cachedRow) {
        try {
          const parsed = JSON.parse(cachedRow.payload) as PublicGlossResult;
          return c.json({ ...parsed, cached: true });
        } catch {
          /* Recompute corrupt cache row. */
        }
      }

      const dictEntry = kind === 'word' ? lookupEntry(LOCAL_USER_ID, rawText, rawLang) : undefined;
      const dictFallback = buildDictResult(rawText, dictEntry);
      if (
        dictFallback &&
        dictEntry &&
        (targetLocale === 'en' ||
          dictEntry.senseLanguage === targetLocale ||
          targetLocale === rawLang)
      ) {
        database
          .prepare(
            'INSERT OR REPLACE INTO public_chapter_gloss_cache (language, slug, targetLocale, kind, normalizedText, payload, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            rawLang,
            rawSlug,
            targetLocale,
            kind,
            normalizedText,
            JSON.stringify(dictFallback),
            new Date().toISOString(),
          );
        return c.json(dictFallback);
      }

      if (!aiLimiter.tryConsume(ip)) {
        return c.json({ error: 'rate_limited', fallback: dictFallback }, 429);
      }

      const langName = getLanguageConfig(rawLang).name;
      const targetName = SUPPORTED_LOCALES[targetLocale] ?? 'English';

      try {
        const provider = getLlmProvider();
        const result =
          kind === 'word'
            ? await runCompleteJson<Record<string, unknown>>(provider, {
                messages: [
                  {
                    role: 'user',
                    content: buildPublicWordPrompt(langName, targetName, rawText, rawSentence),
                  },
                ],
                task: 'word-gloss',
                maxTokens: 220,
              })
            : await runCompleteJson<Record<string, unknown>>(provider, {
                messages: [
                  {
                    role: 'user',
                    content: buildPublicPhrasePrompt(langName, targetName, rawText, rawSentence),
                  },
                ],
                task: 'phrase-simple',
                maxTokens: 260,
              });

        const meaning = typeof result.meaning === 'string' ? result.meaning.trim() : '';
        if (!meaning) {
          if (dictFallback) return c.json(dictFallback);
          return c.json({ error: 'lookup_unavailable' }, 503);
        }

        const payload: PublicGlossResult = {
          kind,
          text: rawText,
          meaning,
          ...(typeof result.pos === 'string' && result.pos.trim()
            ? { pos: result.pos.trim() }
            : {}),
          ...(typeof result.phonetic === 'string' && result.phonetic.trim()
            ? { phonetic: result.phonetic.trim() }
            : {}),
          ...(typeof result.literalBreakdown === 'string' && result.literalBreakdown.trim()
            ? { literalBreakdown: result.literalBreakdown.trim() }
            : {}),
          ...(typeof result.note === 'string' && result.note.trim()
            ? { note: result.note.trim() }
            : {}),
          source: 'ai',
        };

        database
          .prepare(
            'INSERT OR REPLACE INTO public_chapter_gloss_cache (language, slug, targetLocale, kind, normalizedText, payload, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            rawLang,
            rawSlug,
            targetLocale,
            kind,
            normalizedText,
            JSON.stringify(payload),
            new Date().toISOString(),
          );

        return c.json(payload);
      } catch {
        if (dictFallback) return c.json(dictFallback);
        return c.json({ error: 'lookup_unavailable' }, 503);
      }
    },
  );

  return app;
}

export default makePublicGlossRoutes();
