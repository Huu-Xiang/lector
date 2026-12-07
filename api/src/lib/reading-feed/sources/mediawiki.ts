import { fetchJson } from '../http';
import type { FeedLanguage, FetchedArticle, ReadingFeedSource, ReadingInterest } from '../types';

interface MediaWikiWikiConfig {
  id: string;
  interest: ReadingInterest;
  language: FeedLanguage;
  host: string;
  license: string;
  licenseUrl: string;
  sampleSize: number;
  variant?: string;
}

interface RandomPage {
  id: number;
  title: string;
}

interface ExtractPage {
  title: string;
  extract?: string;
  fullurl?: string;
  missing?: string;
  thumbnail?: { source?: string };
}

// Random main-namespace pages, not a search query, so the sample rotates with
// every refresh and needs no per-wiki curated category name.
async function fetchRandomPages(
  fetchImpl: typeof fetch,
  host: string,
  limit: number,
): Promise<RandomPage[]> {
  const url = `https://${host}/w/api.php?action=query&list=random&rnnamespace=0&rnlimit=${limit}&format=json`;
  const data = (await fetchJson(fetchImpl, url)) as {
    query?: { random?: RandomPage[] };
  };
  return data.query?.random ?? [];
}

// The TextExtracts MediaWiki extension unreliably drops extracts for all but
// a few pages in a single multi-pageids request (observed empirically, not
// documented). One request per candidate page is slower but actually works.
async function fetchExtractOne(
  fetchImpl: typeof fetch,
  host: string,
  pageId: number,
  variant?: string,
): Promise<ExtractPage | null> {
  const variantParam = variant ? `&variant=${variant}` : '';
  const url = `https://${host}/w/api.php?action=query&prop=extracts|info|pageimages&explaintext=1&inprop=url&piprop=thumbnail&pithumbsize=640&pageids=${pageId}&format=json${variantParam}`;
  const data = (await fetchJson(fetchImpl, url)) as {
    query?: { pages?: Record<string, ExtractPage> };
  };
  const page = Object.values(data.query?.pages ?? {})[0];
  return page ?? null;
}

async function fetchExtracts(
  fetchImpl: typeof fetch,
  host: string,
  pageIds: number[],
  variant?: string,
): Promise<ExtractPage[]> {
  const pages = await Promise.all(
    pageIds.map((id) => fetchExtractOne(fetchImpl, host, id, variant).catch(() => null)),
  );
  return pages.filter((page): page is ExtractPage => page !== null);
}

function makeMediaWikiSource(wiki: MediaWikiWikiConfig): ReadingFeedSource {
  return {
    id: wiki.id,
    interest: wiki.interest,
    language: wiki.language,
    license: wiki.license,
    licenseUrl: wiki.licenseUrl,
    async fetch(fetchImpl): Promise<FetchedArticle[]> {
      const pages = await fetchRandomPages(fetchImpl, wiki.host, wiki.sampleSize);
      const extracts = await fetchExtracts(
        fetchImpl,
        wiki.host,
        pages.map((p) => p.id),
        wiki.variant,
      );
      const now = new Date().toISOString();
      return extracts
        .filter((page) => !page.missing && page.extract && page.fullurl)
        .map((page) => ({
          source: wiki.id,
          url: page.fullurl!,
          title: page.title,
          author: null,
          license: wiki.license,
          licenseUrl: wiki.licenseUrl,
          publishedAt: now,
          // The page image leads the text, so the reader shows it and a saved copy uses it as cover.
          text: page.thumbnail?.source?.startsWith('https://')
            ? `![](${page.thumbnail.source})\n\n${page.extract!}`
            : page.extract!,
        }));
    },
  };
}

export const WIKIVOYAGE_EN = makeMediaWikiSource({
  id: 'wikivoyage',
  interest: 'travel',
  language: 'en',
  host: 'en.wikivoyage.org',
  license: 'CC BY-SA 3.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/3.0/',
  sampleSize: 15,
});

export const WIKIVOYAGE_FR = makeMediaWikiSource({
  id: 'wikivoyage',
  interest: 'travel',
  language: 'fr',
  host: 'fr.wikivoyage.org',
  license: 'CC BY-SA 3.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/3.0/',
  sampleSize: 15,
});

export const WIKIVOYAGE_ZH = makeMediaWikiSource({
  id: 'wikivoyage',
  interest: 'travel',
  language: 'zh',
  host: 'zh.wikivoyage.org',
  license: 'CC BY-SA 3.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/3.0/',
  sampleSize: 15,
  variant: 'zh-cn',
});

export const SIMPLE_WIKIPEDIA_EN = makeMediaWikiSource({
  id: 'simple-wikipedia',
  interest: 'science',
  language: 'en',
  host: 'simple.wikipedia.org',
  license: 'CC BY-SA 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
  sampleSize: 15,
});

export const VIKIDIA_FR = makeMediaWikiSource({
  id: 'vikidia',
  interest: 'science',
  language: 'fr',
  host: 'fr.vikidia.org',
  license: 'CC BY-SA 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
  sampleSize: 15,
});

export const WIKIVOYAGE_ES = makeMediaWikiSource({
  id: 'wikivoyage',
  interest: 'travel',
  language: 'es',
  host: 'es.wikivoyage.org',
  license: 'CC BY-SA 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
  sampleSize: 15,
});

export const VIKIDIA_ES = makeMediaWikiSource({
  id: 'vikidia',
  interest: 'science',
  language: 'es',
  host: 'es.vikidia.org',
  license: 'CC BY-SA 3.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/3.0/',
  sampleSize: 15,
});
