import { describe, expect, it } from 'vitest';
import { nativeLocale, fallbackMessages } from './native-locale';
describe('native locale', () => {
  it.each(['en', 'zh-CN', 'zh-TW', 'ja', 'ko', 'ru', 'fr'])(
    'keeps saved %s ahead of device language',
    (locale) => expect(nativeLocale(locale, ['en-US'])).toBe(locale),
  );
  it('ignores corrupt and unsupported settings', () => {
    expect(nativeLocale({}, ['zh-Hant-HK'])).toBe('zh-TW');
    expect(nativeLocale('xx', ['ja-JP'])).toBe('ja');
    expect(nativeLocale(null, ['fr-FR'])).toBe('fr');
    expect(nativeLocale(null, ['de-DE'])).toBe('en');
  });
  it('fills missing nested keys without overriding translations', () => {
    expect(
      fallbackMessages({ common: { one: 'One', two: 'Two' } }, { common: { one: '一' } }),
    ).toEqual({ common: { one: '一', two: 'Two' } });
  });
});
