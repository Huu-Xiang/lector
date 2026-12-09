/**
 * Single source of truth for the settings-table key policy (#233).
 *
 * SENSITIVE_KEYS are credentials: the settings GET routes mask them as `true`,
 * and the learning-data takeout (`GET /api/data`) omits them entirely. The
 * REDACTION_SENTINEL remains part of restore compatibility for older backups
 * that represented a secret setting without carrying its live value.
 *
 * KNOWN_SETTING_KEYS is every key the app actually writes (settings UI, setup,
 * CLI, boot migrations in db.ts). Settings writes reject anything else — an
 * arbitrary key/value store whose values feed fetch targets and Bearer headers
 * is a footgun otherwise.
 *
 * URL_SETTING_KEYS must parse as http(s): their values become request targets
 * that receive stored credentials (llm/index.ts sends openaiApiKey as a
 * `Authorization: Bearer` header to openaiUrl), so a poisoned URL exfiltrates
 * the key on the next LLM call.
 */
import { DAILY_GOAL_LIMITS, parseDailyGoal } from './daily-goal';
import { isNativeLanguageCode, isValidLanguageCode, LANGUAGES } from './languages';

export const SENSITIVE_KEYS = new Set([
  'anthropicApiKey',
  'claudeOauthToken',
  'lmstudioApiKey',
  'openaiApiKey',
]);

export const REDACTION_SENTINEL = '__REDACTED__';
export const MAX_SETTING_VALUE_BYTES = 64 * 1024;

/**
 * Per-key value ceilings for keys whose shape bounds them far below
 * MAX_SETTING_VALUE_BYTES. The free-tier restore witness
 * (lib/free-takeout-budget.ts) charges the envelope one ceiling per known key,
 * so a key that can only ever hold a few bytes must say so.
 */
const SETTING_VALUE_BYTE_LIMITS: Record<string, number> = {
  // JSON can escape each code point as six bytes, plus two surrounding quotes.
  customDisplayName: 32 * 6 + 2,
  leaderboardVisible: 5,
  ttsVoiceGender: 10,
  // A list of registry codes with no repeats, so the whole registry is the most
  // it can hold.
  enabledLanguages: Buffer.byteLength(JSON.stringify(Object.keys(LANGUAGES)), 'utf8'),
  nativeLanguage: 16,
  readingLevels: 1024,
  // Up to 4 interest ids, e.g. ["news","travel","science","literature"].
  readingInterests: 64,
  reviewGoal: 24,
  // true or false.
  autoSaveLookups: 8,
  autoPronounceOnLookup: 8,
  monolingualExplanations: 8,
  // 'saved' | 'smart' | 'clean'
  wordHighlightMode: 12,
  dailyGoal: 48,
  // An ISO timestamp, quoted.
  aiNoticeAcceptedAt: 40,
};

export function settingValueByteLimit(key: string): number {
  return SETTING_VALUE_BYTE_LIMITS[key] ?? MAX_SETTING_VALUE_BYTES;
}

export const URL_SETTING_KEYS = new Set(['openaiUrl', 'ankiConnectUrl', 'apfelUrl', 'lmstudioUrl']);

export const KNOWN_SETTING_KEYS = new Set([
  // Core
  'customDisplayName',
  'leaderboardVisible',
  'targetLanguage',
  'enabledLanguages',
  'nativeLanguage',
  'timezone',
  'ttsVoiceGender',
  // CEFR level per target language, e.g. { "en": "B1" }: picks the free books shown first.
  'readingLevels',
  // Opt-in topics for the reading feed (setup), e.g. ["news","travel"].
  'readingInterests',
  // Word review: 'recognize' (default) or 'recognize_spell'.
  'reviewGoal',
  // Reader: save a looked-up word at once. Unset means on.
  'autoSaveLookups',
  // Reader: auto-speak a word on tap. Unset means off (quiet by default).
  'autoPronounceOnLookup',
  // Reader: explain words and phrases in the target language instead of native.
  'monolingualExplanations',
  // Reader: body word marking mode ('saved' | 'smart' | 'clean'). Unset means 'saved'.
  'wordHighlightMode',
  // Daily goal for the streak: { kind: 'minutes' | 'reviews', target }.
  'dailyGoal',
  'aiNoticeAcceptedAt',
  // LLM provider config (Settings → AI, setup)
  'llmProvider',
  'openaiPreset',
  'openaiUrl',
  'openaiModel',
  'openaiApiKey',
  'anthropicApiKey',
  'claudeOauthToken',
  'anthropicAuthMode',
  // Anki
  'ankiConnectUrl',
  // Anki transport (#241): 'ankiconnect' (browser→localhost, the selfhost
  // default) or 'addon' (server-side queue + Lector Sync addon — forced in
  // cloud, opt-in for self-hosters whose Lector is HTTPS/remote).
  'ankiTransport',
  // Legacy provider keys — no longer written by the UI, but db.ts boot
  // migrations still read them and older DBs/CLI flows may round-trip them.
  'ollamaModel',
  'apfelUrl',
  'apfelModel',
  'lmstudioUrl',
  'lmstudioModel',
  'lmstudioApiKey',
]);

/**
 * Validate one settings write. Returns an error message, or null when the
 * write is acceptable. An empty string is allowed for URL keys — it means
 * "unset the endpoint" (the settings UI writes '' to clear a field).
 */
const ANKI_TRANSPORTS = new Set(['ankiconnect', 'addon']);
const CEFR_LEVELS = new Set(['A1', 'A2', 'B1', 'B2', 'C1', 'C2']);
const REVIEW_GOALS = new Set(['recognize', 'recognize_spell']);
const WORD_HIGHLIGHT_MODES = new Set(['saved', 'smart', 'clean']);
const READING_INTERESTS = new Set(['news', 'travel', 'science', 'literature']);

export function validateSettingWrite(key: string, value: unknown): string | null {
  if (!KNOWN_SETTING_KEYS.has(key)) return `Unknown setting key: ${key}`;
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return `${key} must be JSON-serializable`;
  }
  if (serialized === undefined) return `${key} must be JSON-serializable`;
  const byteLimit = settingValueByteLimit(key);
  if (Buffer.byteLength(serialized, 'utf8') > byteLimit) {
    return `${key} exceeds the ${byteLimit}-byte setting limit`;
  }
  if (key === 'ttsVoiceGender' && value !== 'female' && value !== 'male')
    return "ttsVoiceGender must be 'female' or 'male'";
  if (key === 'leaderboardVisible' && typeof value !== 'boolean')
    return 'leaderboardVisible must be true or false';
  if (key === 'customDisplayName' && (typeof value !== 'string' || Array.from(value).length > 32))
    return 'customDisplayName must be a string of at most 32 characters';
  if (key === 'targetLanguage' && (typeof value !== 'string' || !isValidLanguageCode(value))) {
    return 'targetLanguage must be a supported language';
  }
  if (key === 'nativeLanguage' && !isNativeLanguageCode(value)) {
    return 'nativeLanguage must be a supported language';
  }
  if (key === 'readingLevels') {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return 'readingLevels must map language codes to CEFR levels';
    }
    for (const [code, level] of Object.entries(value)) {
      if (!isValidLanguageCode(code) || !CEFR_LEVELS.has(level as string)) {
        return 'readingLevels must map language codes to CEFR levels';
      }
    }
  }
  if (key === 'readingInterests') {
    if (!Array.isArray(value)) return 'readingInterests must be an array of interest ids';
    if (value.some((id) => typeof id !== 'string' || !READING_INTERESTS.has(id))) {
      return 'readingInterests must list known interest ids only';
    }
    if (new Set(value).size !== value.length) {
      return 'readingInterests must not repeat an interest';
    }
  }
  if (key === 'dailyGoal' && !parseDailyGoal(value)) {
    return `dailyGoal must be { kind: 'minutes' (${DAILY_GOAL_LIMITS.minutes.join('-')}) or 'reviews' (${DAILY_GOAL_LIMITS.reviews.join('-')}), target }`;
  }
  if (key === 'reviewGoal' && (typeof value !== 'string' || !REVIEW_GOALS.has(value))) {
    return "reviewGoal must be 'recognize' or 'recognize_spell'";
  }
  if (key === 'autoSaveLookups' && typeof value !== 'boolean') {
    return 'autoSaveLookups must be true or false';
  }
  if (key === 'autoPronounceOnLookup' && typeof value !== 'boolean') {
    return 'autoPronounceOnLookup must be true or false';
  }
  if (
    key === 'wordHighlightMode' &&
    (typeof value !== 'string' || !WORD_HIGHLIGHT_MODES.has(value))
  ) {
    return "wordHighlightMode must be 'saved', 'smart', or 'clean'";
  }
  if (key === 'monolingualExplanations' && typeof value !== 'boolean') {
    return 'monolingualExplanations must be true or false';
  }
  if (key === 'enabledLanguages') {
    if (!Array.isArray(value)) return 'enabledLanguages must be an array of language codes';
    if (value.length === 0) return 'enabledLanguages must list at least one language';
    if (value.some((code) => typeof code !== 'string' || !isValidLanguageCode(code))) {
      return 'enabledLanguages must list supported languages only';
    }
    // No repeats: the byte ceiling above is the registry, and a repeated code
    // would let the value grow past it.
    if (new Set(value).size !== value.length) {
      return 'enabledLanguages must not repeat a language';
    }
  }
  if (key === 'ankiTransport' && value !== '' && value !== null) {
    if (typeof value !== 'string' || !ANKI_TRANSPORTS.has(value)) {
      return "ankiTransport must be 'ankiconnect' or 'addon'";
    }
  }
  if (URL_SETTING_KEYS.has(key) && value !== '' && value !== null) {
    if (typeof value !== 'string') return `${key} must be a string URL`;
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      return `${key} must be a valid http(s) URL`;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return `${key} must be a valid http(s) URL`;
    }
  }
  return null;
}
