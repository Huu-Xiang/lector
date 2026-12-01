import { isLocalNative } from '../native-session';
const COVER_CACHE = 'readfox-static-v2';

export async function warmLanguageCovers(
  language: string,
  urls: readonly string[],
  signal?: AbortSignal,
): Promise<void> {
  if (
    isLocalNative() ||
    typeof window === 'undefined' ||
    typeof caches === 'undefined' ||
    signal?.aborted ||
    !/^[a-z]{2,3}(?:-[a-zA-Z0-9]+)*$/.test(language)
  ) {
    return;
  }
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData) return;

  const pending = [...new Set(urls)].flatMap((source) => {
    try {
      const url = new URL(source, window.location.origin);
      return url.origin === window.location.origin &&
        !url.username &&
        !url.password &&
        url.pathname.startsWith(`/library-covers/${language}/`)
        ? [url.href]
        : [];
    } catch {
      return [];
    }
  });
  try {
    const cache = await caches.open(COVER_CACHE);
    let index = 0;
    const worker = async () => {
      while (!signal?.aborted && index < pending.length) {
        const url = pending[index++];
        try {
          if (await cache.match(url)) continue;
          if (signal?.aborted) return;
          const response = await fetch(url, { signal, credentials: 'omit' });
          if (response.ok && !response.redirected && !signal?.aborted) {
            await cache.put(url, response);
          }
        } catch {
          // Cover warming must not interrupt navigation when offline or over quota.
        }
      }
    };
    await Promise.all([worker(), worker()]);
  } catch {
    // Cache Storage may be unavailable in private browsing.
  }
}

export async function readCachedCover(source: string): Promise<Blob | null> {
  if (isLocalNative() || typeof window === 'undefined' || typeof caches === 'undefined')
    return null;
  try {
    const url = new URL(source, window.location.origin);
    if (url.origin !== window.location.origin || !url.pathname.startsWith('/library-covers/'))
      return null;
    const response = await (await caches.open(COVER_CACHE)).match(url.href);
    return response ? response.blob() : null;
  } catch {
    return null;
  }
}
