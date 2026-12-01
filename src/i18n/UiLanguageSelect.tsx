'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Globe } from 'lucide-react';
import { toast } from 'sonner';
import { Select } from '@/components/ui/select';
import { loadNative, saveNativeLanguage } from '@/lib/library-titles';
import { NATIVE_LANGUAGES, nativeLanguageFromLocale } from '@/lib/languages';
import {
  isPublicSeoPath,
  localizePublicPath,
  parsePublicLocalePath,
  stripPublicLocalePrefix,
} from '@/lib/public-locale';
import { LANDING_ROOT_ID } from '@/lib/api-base';
import { isLocalNative } from '@/lib/native-session';
import { changeNativeLocale } from './native-locale';
import { LOCALE_COOKIE, UI_LOCALES } from './locales';

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

function writeLocaleCookie(code: string) {
  document.cookie = `${LOCALE_COOKIE}=${code}; path=/; max-age=${ONE_YEAR_SECONDS}; samesite=lax`;
}

export default function UiLanguageSelect({
  className = '',
  showLabel = false,
  accessibleLabel,
}: {
  className?: string;
  /** Show a visible "Interface language" caption above the select. */
  showLabel?: boolean;
  accessibleLabel?: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const locale = useLocale();
  const t = useTranslations('uiLanguage');

  function change(code: string) {
    if (isLocalNative()) {
      changeNativeLocale(code);
      return;
    }
    writeLocaleCookie(code);
    const isLocalizedRoute = pathname ? parsePublicLocalePath(pathname) !== null : false;
    const isPublicLanding =
      pathname === '/' &&
      typeof document !== 'undefined' &&
      document.getElementById(LANDING_ROOT_ID) !== null;
    const basePath = pathname ? stripPublicLocalePrefix(pathname) : '';
    const shouldSyncPublicUrl =
      pathname !== null &&
      (isLocalizedRoute || isPublicLanding || (basePath !== '/' && isPublicSeoPath(basePath)));
    if (shouldSyncPublicUrl && pathname) {
      const nextPath = localizePublicPath(pathname, code);
      if (nextPath !== pathname) {
        const suffix =
          typeof window !== 'undefined' ? `${window.location.search}${window.location.hash}` : '';
        if (nextPath === '/' && typeof window !== 'undefined') {
          void offerNativeSwitch(code);
          window.location.assign(`${nextPath}${suffix}`);
          return;
        }
        router.push(`${nextPath}${suffix}`);
        void offerNativeSwitch(code);
        return;
      }
    }
    router.refresh();
    void offerNativeSwitch(code);
  }

  // The interface language and the translation language are separate settings.
  // After a switch, offer to move the translation language too; signed-out visitors get nothing.
  async function offerNativeSwitch(code: string) {
    const wanted = nativeLanguageFromLocale(code);
    const saved = await loadNative();
    if (!saved || saved === wanted) return;
    const name = NATIVE_LANGUAGES.find((l) => l.code === wanted)?.native ?? wanted;
    toast(t('alsoNative', { language: name }), {
      duration: 15000,
      action: {
        label: t('alsoNativeYes'),
        onClick: () => {
          saveNativeLanguage(wanted).then(
            () => toast.success(t('alsoNativeDone')),
            () => toast.error(t('alsoNativeFailed')),
          );
        },
      },
      cancel: { label: t('alsoNativeNo'), onClick: () => {} },
    });
  }

  return (
    <div>
      {showLabel && <p className="mb-1 text-xs text-muted-foreground">{t('label')}</p>}
      <div className="relative">
        <Globe
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <Select
          value={locale}
          onChange={(e) => change(e.target.value)}
          aria-label={accessibleLabel ?? t('label')}
          title={t('label')}
          data-testid="ui-language-select"
          className={`h-8 py-0 pl-8 text-xs md:text-xs ${className}`}
        >
          {UI_LOCALES.map((l) => (
            <option key={l.code} value={l.code}>
              {l.native}
            </option>
          ))}
        </Select>
      </div>
    </div>
  );
}
