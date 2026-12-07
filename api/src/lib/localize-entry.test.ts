import '../test-guard';
import { beforeEach, describe, expect, test } from 'bun:test';
import { db } from '../db';
import type { EntitlementsEngine } from './entitlements';
import type { LLMProvider } from './llm';
import { localizeEntry, type LocalizeDeps } from './localize-entry';
import { InMemoryTranslationBurstLimiter } from './rate-limit';

beforeEach(() => {
  db.prepare(
    "DELETE FROM settings WHERE key IN ('nativeLanguage', 'monolingualExplanations')",
  ).run();
  db.prepare(
    "INSERT INTO settings (userId, key, value) VALUES ('local', 'nativeLanguage', '\"ja\"')",
  ).run();
});

function setup(glosses: unknown) {
  const writes: string[][] = [];
  const provider: LLMProvider = {
    name: 'fake',
    model: 'fake',
    async complete() {
      return JSON.stringify({ glosses });
    },
    async *stream() {
      yield '';
    },
    async healthCheck() {
      return { ok: true };
    },
  };
  const deps: LocalizeDeps = {
    providerForUser: () => provider,
    engine: { resolveEntitlements: () => ({ byok: false }) } as unknown as EntitlementsEngine,
    rateLimiter: new InMemoryTranslationBurstLimiter({ localizePerWindow: 100 }),
    dailyLocalizeLimiter: new InMemoryTranslationBurstLimiter({ localizePerWindow: 100 }),
    entryCache: { get: () => null, put: (_l, _n, _w, values) => writes.push(values) },
    lookupEntry: () => ({
      word: 'chien',
      source: 'dict',
      senses: [
        { partOfSpeech: 'noun', gloss: 'dog' },
        { partOfSpeech: 'verb', gloss: 'follow' },
      ],
    }),
  };
  return { deps, writes };
}

describe('localizeEntry response shape', () => {
  test('caches exact valid results', async () => {
    const { deps, writes } = setup(['犬', '追う']);
    expect(await localizeEntry(deps, 'local', 'chien', 'fr')).toMatchObject({
      status: 'ok',
      senses: [{ gloss: '犬' }, { gloss: '追う' }],
    });
    expect(writes).toEqual([['犬', '追う']]);
  });
  test('trims and truncates extra results without caching', async () => {
    const { deps, writes } = setup([' 犬 ', 'あ'.repeat(301), 'extra']);
    const result = await localizeEntry(deps, 'local', 'chien', 'fr');
    expect(result).toMatchObject({
      status: 'ok',
      senses: [{ gloss: '犬' }, { gloss: 'あ'.repeat(300) }],
    });
    expect(writes).toEqual([]);
  });
  test('pads missing results with the source without caching', async () => {
    const { deps, writes } = setup([' 犬 ']);
    expect(await localizeEntry(deps, 'local', 'chien', 'fr')).toMatchObject({
      status: 'ok',
      senses: [{ gloss: '犬' }, { gloss: 'follow' }],
    });
    expect(writes).toEqual([]);
  });
  test('falls back without caching malformed results', async () => {
    for (const glosses of [null, [], [null], ['', 'x', 'y'], ['x', '']]) {
      const { deps, writes } = setup(glosses);
      expect(await localizeEntry(deps, 'local', 'chien', 'fr')).toEqual({ status: 'none' });
      expect(writes).toEqual([]);
    }
  });
});
