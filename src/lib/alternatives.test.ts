import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createTranslator } from 'next-intl';
import { isAuthRoute } from './api-base';
import {
  ALTERNATIVE_COMPETITORS,
  COMPETITOR_DISPLAY_NAMES,
  COMPETITOR_FAQ_KEYS,
  COMPARISON_ROWS,
  alternativeJsonLd,
  alternativePath,
  alternativesHubJsonLd,
  isAlternativeCompetitor,
} from './alternatives';

describe('alternatives', () => {
  it('supports all comparisons and rejects unknown competitors', () => {
    expect(ALTERNATIVE_COMPETITORS).toEqual([
      'lingq',
      'readlang',
      'migaku',
      'language-reactor',
      'beelinguapp',
      'duolingo',
      'clozemaster',
    ]);
    for (const competitor of ALTERNATIVE_COMPETITORS) {
      expect(isAlternativeCompetitor(competitor)).toBe(true);
      expect(alternativePath(competitor)).toBe(`/alternatives/${competitor}`);
      expect(isAuthRoute(alternativePath(competitor))).toBe(true);
    }
    expect(isAlternativeCompetitor('unknown')).toBe(false);
  });

  it('marks /alternatives routes as public auth-exempt routes', () => {
    expect(isAuthRoute('/alternatives')).toBe(true);
    expect(isAuthRoute('/alternatives/lingq')).toBe(true);
    expect(isAuthRoute('/alternatives/readlang')).toBe(true);
  });

  it('emits SoftwareApplication, FAQPage, and localized BreadcrumbList structured data', () => {
    const ld = alternativeJsonLd({
      competitor: 'lingq',
      url: 'https://readfox.app/ja/alternatives/lingq',
      title: 'Readfox vs LingQ',
      description: 'Compare Readfox and LingQ.',
      allLabel: 'Home',
      hubLabel: 'Alternatives',
      localePrefix: '/ja',
      inLanguage: 'ja',
      faq: [{ q: 'Can I import LingQ words?', a: 'Yes, via CSV.' }],
    });
    expect(ld.map((item) => item['@type'])).toEqual([
      'SoftwareApplication',
      'FAQPage',
      'BreadcrumbList',
    ]);
    expect(ld[0]?.isSimilarTo).toEqual({ '@type': 'SoftwareApplication', name: 'LingQ' });
    const faq = ld[1] as { mainEntity: Array<{ name: string }> };
    expect(faq.mainEntity[0]?.name).toBe('Can I import LingQ words?');
    const breadcrumb = ld[2] as { itemListElement: Array<{ item: string; position: number }> };
    expect(breadcrumb.itemListElement.map((e) => e.item)).toEqual([
      'https://readfox.app/ja',
      'https://readfox.app/ja/alternatives',
      'https://readfox.app/ja/alternatives/lingq',
    ]);
  });

  it('has a display name for each comparison', () => {
    for (const competitor of ALTERNATIVE_COMPETITORS) {
      expect(COMPETITOR_DISPLAY_NAMES[competitor]).toBeTruthy();
    }
  });

  it.each(ALTERNATIVE_COMPETITORS)('uses the correct structured-data name for %s', (competitor) => {
    const ld = alternativeJsonLd({
      competitor,
      url: `https://readfox.app${alternativePath(competitor)}`,
      title: 'Comparison',
      description: 'Comparison',
      allLabel: 'Home',
      faq: [],
    });
    expect(ld[0]?.isSimilarTo).toEqual({
      '@type': 'SoftwareApplication',
      name: COMPETITOR_DISPLAY_NAMES[competitor],
    });
  });

  it.each(['en', 'zh-CN', 'zh-TW', 'ja', 'ko', 'ru', 'fr'])(
    'renders every comparison message in %s',
    (locale) => {
      const messages = JSON.parse(readFileSync(`messages/${locale}.json`, 'utf8'));
      const translate = createTranslator({ locale, messages, namespace: 'alternatives' });
      const values = {
        books: 277,
        plusPrice: '$3',
        freeLookups: 300,
        freeDetailed: 50,
        proDetailed: 1000,
      };
      for (const competitor of ALTERNATIVE_COMPETITORS) {
        for (const key of ['metaTitle', 'metaDescription', 'title', 'summary']) {
          expect(translate(`${competitor}.${key}`, values)).toBeTruthy();
        }
        for (const row of COMPARISON_ROWS) {
          expect(translate(`${competitor}.rows.${row}`)).toBeTruthy();
          expect(translate(`rows.${row}.readfox`, values)).toBeTruthy();
        }
        for (const index of [1, 2, 3]) {
          expect(translate(`${competitor}.readfoxWins.w${index}`, values)).toBeTruthy();
          expect(translate(`${competitor}.competitorWins.w${index}`)).toBeTruthy();
        }
        for (const key of COMPETITOR_FAQ_KEYS[competitor]) {
          expect(translate(`${competitor}.faq.${key}Q`)).toBeTruthy();
          expect(translate(`${competitor}.faq.${key}A`, values)).toBeTruthy();
        }
      }
    },
  );

  it('emits CollectionPage, ItemList, and BreadcrumbList for /alternatives hub', () => {
    const ld = alternativesHubJsonLd({
      url: 'https://readfox.app/zh-cn/alternatives',
      title: 'How Readfox compares',
      description: 'Compare Readfox with LingQ and Readlang.',
      homeLabel: 'Readfox',
      hubLabel: 'Alternatives',
      localePrefix: '/zh-cn',
      inLanguage: 'zh-CN',
      items: [
        {
          name: 'Readfox vs LingQ',
          url: 'https://readfox.app/zh-cn/alternatives/lingq',
          description: 'Compare with LingQ.',
        },
      ],
    });
    expect(ld.map((item) => item['@type'])).toEqual([
      'CollectionPage',
      'ItemList',
      'BreadcrumbList',
    ]);
    const breadcrumb = ld[2] as { itemListElement: Array<{ item: string }> };
    expect(breadcrumb.itemListElement.map((e) => e.item)).toEqual([
      'https://readfox.app/zh-cn',
      'https://readfox.app/zh-cn/alternatives',
    ]);
  });
});
