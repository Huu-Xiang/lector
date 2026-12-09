import { describe, expect, test } from 'bun:test';
import { settingValueByteLimit, validateSettingWrite } from './settings-keys';

describe('profile setting byte ceilings', () => {
  test('bounds all 32-code-point names including JSON escapes and lone surrogates', () => {
    expect(settingValueByteLimit('customDisplayName')).toBe(194);
    for (const value of [
      '',
      'a'.repeat(32),
      '🦊'.repeat(32),
      '\u0000'.repeat(32),
      '\ud800'.repeat(32),
    ]) {
      expect(Buffer.byteLength(JSON.stringify(value), 'utf8')).toBeLessThanOrEqual(194);
      expect(validateSettingWrite('customDisplayName', value)).toBeNull();
    }
    expect(Buffer.byteLength(JSON.stringify('\u0000'.repeat(32)), 'utf8')).toBe(194);
    expect(validateSettingWrite('customDisplayName', '🦊'.repeat(33))).not.toBeNull();
  });

  test('bounds both leaderboard visibility values by the longer false literal', () => {
    expect(settingValueByteLimit('leaderboardVisible')).toBe(5);
    for (const value of [true, false]) {
      expect(Buffer.byteLength(JSON.stringify(value), 'utf8')).toBeLessThanOrEqual(5);
      expect(validateSettingWrite('leaderboardVisible', value)).toBeNull();
    }
    expect(validateSettingWrite('leaderboardVisible', 'false')).not.toBeNull();
  });
});

describe('nativeLanguage setting', () => {
  test('accepts a listed language and rejects anything else', () => {
    expect(validateSettingWrite('nativeLanguage', 'zh-CN')).toBeNull();
    expect(validateSettingWrite('nativeLanguage', 'xx')).not.toBeNull();
    expect(validateSettingWrite('nativeLanguage', 5)).not.toBeNull();
  });
});

describe('readingLevels setting', () => {
  test('maps language codes to CEFR levels', () => {
    expect(validateSettingWrite('readingLevels', { en: 'B1', fr: 'A2' })).toBeNull();
    expect(validateSettingWrite('readingLevels', {})).toBeNull();
    expect(validateSettingWrite('readingLevels', { en: 'B3' })).not.toBeNull();
    expect(validateSettingWrite('readingLevels', { xx: 'B1' })).not.toBeNull();
    expect(validateSettingWrite('readingLevels', ['B1'])).not.toBeNull();
    expect(validateSettingWrite('readingLevels', 'B1')).not.toBeNull();
  });
});

describe('readingInterests setting', () => {
  test('accepts a list of known interest ids, with no repeats', () => {
    expect(validateSettingWrite('readingInterests', [])).toBeNull();
    expect(validateSettingWrite('readingInterests', ['news', 'travel'])).toBeNull();
    expect(
      validateSettingWrite('readingInterests', ['news', 'travel', 'science', 'literature']),
    ).toBeNull();
    expect(validateSettingWrite('readingInterests', ['news', 'news'])).not.toBeNull();
    expect(validateSettingWrite('readingInterests', ['sports'])).not.toBeNull();
    expect(validateSettingWrite('readingInterests', 'news')).not.toBeNull();
    expect(validateSettingWrite('readingInterests', [1])).not.toBeNull();
  });
});

describe('dailyGoal setting', () => {
  test('accepts a minutes or reviews goal and rejects anything else', () => {
    expect(validateSettingWrite('dailyGoal', { kind: 'minutes', target: 10 })).toBeNull();
    expect(validateSettingWrite('dailyGoal', { kind: 'reviews', target: 20 })).toBeNull();
    expect(validateSettingWrite('dailyGoal', { kind: 'minutes', target: 500 })).toBeNull();
    expect(validateSettingWrite('dailyGoal', { kind: 'reviews', target: 999 })).toBeNull();
    expect(validateSettingWrite('dailyGoal', { kind: 'minutes', target: 501 })).not.toBeNull();
    expect(validateSettingWrite('dailyGoal', { kind: 'reviews', target: 1000 })).not.toBeNull();
    expect(validateSettingWrite('dailyGoal', 'minutes')).not.toBeNull();
  });
});

describe('reviewGoal setting', () => {
  test('accepts the two goals only', () => {
    expect(validateSettingWrite('reviewGoal', 'recognize')).toBeNull();
    expect(validateSettingWrite('reviewGoal', 'recognize_spell')).toBeNull();
    expect(validateSettingWrite('reviewGoal', 'spell')).not.toBeNull();
    expect(validateSettingWrite('reviewGoal', 1)).not.toBeNull();
  });
});

describe('autoSaveLookups setting', () => {
  test('accepts a boolean only', () => {
    expect(validateSettingWrite('autoSaveLookups', true)).toBeNull();
    expect(validateSettingWrite('autoSaveLookups', false)).toBeNull();
    expect(validateSettingWrite('autoSaveLookups', 'false')).not.toBeNull();
    expect(validateSettingWrite('autoSaveLookups', 0)).not.toBeNull();
  });
});

describe('monolingualExplanations setting', () => {
  test('accepts a boolean only', () => {
    expect(validateSettingWrite('monolingualExplanations', true)).toBeNull();
    expect(validateSettingWrite('monolingualExplanations', false)).toBeNull();
    expect(validateSettingWrite('monolingualExplanations', 'true')).not.toBeNull();
    expect(validateSettingWrite('monolingualExplanations', 1)).not.toBeNull();
    expect(validateSettingWrite('monolingualExplanations', null)).not.toBeNull();
  });
});

describe('autoPronounceOnLookup setting', () => {
  test('accepts a boolean only', () => {
    expect(validateSettingWrite('autoPronounceOnLookup', true)).toBeNull();
    expect(validateSettingWrite('autoPronounceOnLookup', false)).toBeNull();
    expect(validateSettingWrite('autoPronounceOnLookup', 'true')).not.toBeNull();
    expect(validateSettingWrite('autoPronounceOnLookup', 0)).not.toBeNull();
    expect(validateSettingWrite('autoPronounceOnLookup', null)).not.toBeNull();
  });
});

describe('wordHighlightMode setting', () => {
  test('accepts saved, smart, or clean only', () => {
    expect(validateSettingWrite('wordHighlightMode', 'saved')).toBeNull();
    expect(validateSettingWrite('wordHighlightMode', 'smart')).toBeNull();
    expect(validateSettingWrite('wordHighlightMode', 'clean')).toBeNull();
    expect(validateSettingWrite('wordHighlightMode', 'underline')).not.toBeNull();
    expect(validateSettingWrite('wordHighlightMode', '')).not.toBeNull();
    expect(validateSettingWrite('wordHighlightMode', 1)).not.toBeNull();
    expect(validateSettingWrite('wordHighlightMode', null)).not.toBeNull();
  });
});

test('voice gender is a bounded enum', () => {
  expect(validateSettingWrite('ttsVoiceGender', 'female')).toBeNull();
  expect(validateSettingWrite('ttsVoiceGender', 'male')).toBeNull();
  expect(validateSettingWrite('ttsVoiceGender', 'other')).not.toBeNull();
  expect(validateSettingWrite('ttsVoiceGender', null)).not.toBeNull();
});
