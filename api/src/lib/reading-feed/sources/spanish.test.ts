import { describe, expect, test } from 'bun:test';
import { READING_FEED_SOURCES } from './index';
import { GLOBAL_VOICES_ES } from './global-voices';
import { VIKIDIA_ES, WIKIVOYAGE_ES } from './mediawiki';
import { sourceName } from '../source-names';

const fakeFetch = (reply: (url: URL) => unknown): typeof fetch =>
  Object.assign(
    async (input: string | URL | Request) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      return new Response(JSON.stringify(reply(url)));
    },
    { preconnect: fetch.preconnect },
  ) as typeof fetch;

describe('Spanish Discover sources', () => {
  test('registers exactly one Spanish source per topic with shared display names', () => {
    const spanish = READING_FEED_SOURCES.filter((source) => source.language === 'es');
    expect(spanish.map((source) => source.interest).sort()).toEqual(['news', 'science', 'travel']);
    expect(spanish).toContain(GLOBAL_VOICES_ES);
    expect(spanish).toContain(VIKIDIA_ES);
    expect(VIKIDIA_ES.license).toBe('CC BY-SA 3.0');
    expect(VIKIDIA_ES.licenseUrl).toBe('https://creativecommons.org/licenses/by-sa/3.0/');
    expect(spanish).toContain(WIKIVOYAGE_ES);
    expect(WIKIVOYAGE_ES.license).toBe('CC BY-SA 4.0');
    expect(WIKIVOYAGE_ES.licenseUrl).toBe('https://creativecommons.org/licenses/by-sa/4.0/');
    expect(spanish.map((source) => sourceName(source.id)).sort()).toEqual([
      'Global Voices',
      'Vikidia',
      'Wikivoyage',
    ]);
  });

  test('fetches and parses Spanish Global Voices news with attribution', async () => {
    const articles = await GLOBAL_VOICES_ES.fetch(
      fakeFetch((url) => {
        expect(url.href).toBe('https://es.globalvoices.org/wp-json/wp/v2/posts?per_page=30');
        return [
          {
            link: 'https://es.globalvoices.org/2026/12/07/historia/',
            date: '2026-12-07T12:00:00Z',
            title: { rendered: 'Una historia &amp; más' },
            content: { rendered: '<p>La niña visita el río.</p>' },
          },
        ];
      }),
    );
    expect(articles).toHaveLength(1);
    expect(articles[0]).toMatchObject({
      title: 'Una historia & más',
      source: 'global-voices',
      license: 'CC BY 3.0',
      text: 'La niña visita el río.',
    });
    expect(await GLOBAL_VOICES_ES.fetch(fakeFetch(() => []))).toEqual([]);
  });

  for (const [source, host] of [
    [WIKIVOYAGE_ES, 'es.wikivoyage.org'],
    [VIKIDIA_ES, 'es.vikidia.org'],
  ] as const) {
    test(`${host} samples the Spanish wiki and skips missing extracts`, async () => {
      const calls: URL[] = [];
      const articles = await source.fetch(
        fakeFetch((url) => {
          calls.push(url);
          expect(url.host).toBe(host);
          if (url.searchParams.get('list') === 'random') {
            expect(url.searchParams.get('rnnamespace')).toBe('0');
            return { query: { random: [{ id: 1 }, { id: 2 }] } };
          }
          if (url.searchParams.get('pageids') === '2')
            return { query: { pages: { '2': { missing: '' } } } };
          return {
            query: {
              pages: {
                '1': {
                  title: 'El río',
                  extract: 'El río cruza la ciudad.',
                  fullurl: `https://${host}/wiki/Río`,
                },
              },
            },
          };
        }),
      );
      expect(calls).toHaveLength(3);
      expect(articles).toHaveLength(1);
      expect(articles[0]).toMatchObject({
        source: source.id,
        title: 'El río',
        license: source.license,
        licenseUrl: source.licenseUrl,
      });
      expect(await source.fetch(fakeFetch(() => ({ query: { random: [] } })))).toEqual([]);
    });
  }
});
