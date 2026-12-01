import { DEFAULT_LOCALE, isUiLocale, matchLocale } from './locales';
import type { MessageTree } from './namespaces';
export const NATIVE_LOCALE_EVENT = 'readfox:native-locale';
export function nativeLocale(saved: unknown, devices: readonly string[]): string {
  if (isUiLocale(saved)) return saved;
  for (const tag of devices) {
    const match = matchLocale(tag);
    if (match) return match;
  }
  return DEFAULT_LOCALE;
}
export function fallbackMessages(english: MessageTree, selected: MessageTree): MessageTree {
  const result = { ...english };
  for (const [key, value] of Object.entries(selected)) {
    const old = result[key];
    result[key] =
      typeof value === 'object' && typeof old === 'object' ? fallbackMessages(old, value) : value;
  }
  return result;
}
export function changeNativeLocale(locale: string) {
  if (isUiLocale(locale))
    window.dispatchEvent(new CustomEvent(NATIVE_LOCALE_EVENT, { detail: locale }));
}
