'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { NATIVE_LOCALE_EVENT, fallbackMessages, nativeLocale } from '@/i18n/native-locale';
import { saveNativeLocale } from '@/lib/native-app';
import type { MessageTree } from '@/i18n/namespaces';
const catalogs: Record<string, () => Promise<{ default: MessageTree }>> = {
  en: () => import('../../messages/en.json'),
  'zh-CN': () => import('../../messages/zh-CN.json'),
  'zh-TW': () => import('../../messages/zh-TW.json'),
  ja: () => import('../../messages/ja.json'),
  ko: () => import('../../messages/ko.json'),
  ru: () => import('../../messages/ru.json'),
};
export default function NativeIntlProvider({ children }: { children: ReactNode }) {
  const [value, setValue] = useState<{ locale: string; messages: MessageTree } | null>(null);
  useEffect(() => {
    let generation = 0;
    let stopped = false;
    async function load(locale: string) {
      const epoch = ++generation;
      const [english, selected] = await Promise.all([catalogs.en(), catalogs[locale]()]);
      if (!stopped && epoch === generation) {
        document.documentElement.lang = locale;
        setValue({ locale, messages: fallbackMessages(english.default, selected.default) });
        void saveNativeLocale(locale);
      }
    }
    const change = (event: Event) => {
      const locale = nativeLocale((event as CustomEvent).detail, []);
      void load(locale);
    };
    window.addEventListener(NATIVE_LOCALE_EVENT, change);
    const saved = window.Capacitor?.Plugins?.Preferences?.get?.({ key: 'readfox.locale' });
    void Promise.resolve(saved)
      .catch(() => null)
      .then((result) =>
        load(
          nativeLocale(
            (result as { value?: string } | null)?.value,
            navigator.languages ?? [navigator.language],
          ),
        ),
      );
    return () => {
      stopped = true;
      window.removeEventListener(NATIVE_LOCALE_EVENT, change);
    };
  }, []);
  return value ? (
    <NextIntlClientProvider {...value} timeZone="UTC" now={new Date(0)}>
      {children}
    </NextIntlClientProvider>
  ) : null;
}
