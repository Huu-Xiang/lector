import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { warmLanguageCovers, readCachedCover } from './covers';
import { scheduleIdle } from './idle';

const origin = 'https://readfox.app';
let entries: Map<string, Response>;
let cache: { match: ReturnType<typeof vi.fn>; put: ReturnType<typeof vi.fn> };

beforeEach(() => {
  entries = new Map();
  cache = {
    match: vi.fn(async (url: string) => entries.get(url)),
    put: vi.fn(async (url: string, response: Response) => {
      entries.set(url, response);
    }),
  };
  vi.stubGlobal('window', { location: { origin }, setTimeout, clearTimeout });
  vi.stubGlobal('navigator', { connection: { saveData: false } });
  vi.stubGlobal('caches', { open: vi.fn(async () => cache) });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('cover')),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('language cover warming', () => {
  it('caches only public covers for the active language and skips existing entries', async () => {
    entries.set(`${origin}/library-covers/en/existing.webp`, new Response('saved'));
    await warmLanguageCovers('en', [
      '/library-covers/en/new.webp',
      '/library-covers/en/new.webp',
      '/library-covers/en/existing.webp',
      '/library-covers/fr/other.webp',
      '/library-covers/en/../fr/traversal.webp',
      'https://other.example/library-covers/en/external.webp',
      '/api/assets/private-cover',
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(`${origin}/library-covers/en/new.webp`, {
      signal: undefined,
      credentials: 'omit',
    });
    expect(caches.open).toHaveBeenCalledWith('readfox-static-v2');
    expect(entries.size).toBe(2);
  });

  it('reads warmed raw cover bytes without a service worker and excludes private or external URLs', async () => {
    await warmLanguageCovers('en', ['/library-covers/en/a.webp']);
    expect(await (await readCachedCover('/library-covers/en/a.webp'))?.text()).toBe('cover');
    expect(await readCachedCover('/api/assets/private')).toBeNull();
    expect(await readCachedCover('https://other.example/library-covers/en/a.webp')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('skips data saver and already aborted requests', async () => {
    vi.stubGlobal('navigator', { connection: { saveData: true } });
    await warmLanguageCovers('en', ['/library-covers/en/a.webp']);
    vi.stubGlobal('navigator', {});
    await warmLanguageCovers('en', ['/library-covers/en/a.webp'], AbortSignal.abort());
    expect(caches.open).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('limits downloads to two workers and stops starting work after abort', async () => {
    const controller = new AbortController();
    const release: (() => void)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            release.push(() => resolve(new Response('cover')));
          }),
      ),
    );
    const warming = warmLanguageCovers(
      'en',
      ['a', 'b', 'c', 'd'].map((name) => `/library-covers/en/${name}.webp`),
      controller.signal,
    );
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    controller.abort();
    release.forEach((done) => done());
    await warming;
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(cache.put).not.toHaveBeenCalled();
  });

  it('quietly tolerates network and storage failures', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    await expect(warmLanguageCovers('en', ['/library-covers/en/a.webp'])).resolves.toBeUndefined();
    vi.stubGlobal('caches', { open: vi.fn().mockRejectedValue(new Error('blocked')) });
    await expect(warmLanguageCovers('en', ['/library-covers/en/a.webp'])).resolves.toBeUndefined();
  });
});

describe('idle scheduling', () => {
  it('cancels the fallback before it runs', () => {
    vi.useFakeTimers();
    const callback = vi.fn();
    const cancel = scheduleIdle(callback);
    cancel();
    vi.runAllTimers();
    expect(callback).not.toHaveBeenCalled();
  });

  it('uses native idle scheduling and cancellation when available', () => {
    const cancelIdleCallback = vi.fn();
    vi.stubGlobal('window', {
      requestIdleCallback: vi.fn(() => 42),
      cancelIdleCallback,
    });
    const callback = vi.fn();
    const cancel = scheduleIdle(callback);
    expect(window.requestIdleCallback).toHaveBeenCalledWith(callback, { timeout: 1500 });
    cancel();
    expect(cancelIdleCallback).toHaveBeenCalledWith(42);
  });
});

describe('service worker cache ownership', () => {
  it('preserves book caches during activation and only reads public assets from its static cache', async () => {
    const listeners: Record<string, (event: unknown) => void> = {};
    const staticCache = { match: vi.fn(async () => new Response('public cover')) };
    const cacheStorage = {
      keys: async () => [
        'readfox-static-v1',
        'readfox-static-v2',
        'readfox-book-private',
        'other-app',
      ],
      delete: vi.fn(async () => true),
      open: vi.fn(async () => staticCache),
      match: vi.fn(),
    };
    runInNewContext(readFileSync('public/sw.js', 'utf8'), {
      self: {
        addEventListener: (name: string, listener: (event: unknown) => void) => {
          listeners[name] = listener;
        },
        location: { origin },
        clients: { claim: async () => {} },
      },
      caches: cacheStorage,
      URL,
      Response,
    });
    let completion: Promise<unknown> | undefined;
    listeners.activate({ waitUntil: (promise: Promise<unknown>) => (completion = promise) });
    await completion;
    expect(cacheStorage.delete).toHaveBeenCalledExactlyOnceWith('readfox-static-v1');
    listeners.fetch({
      request: new Request(`${origin}/library-covers/en/book.webp`),
      respondWith: (promise: Promise<unknown>) => (completion = promise),
    });
    await completion;
    expect(cacheStorage.open).toHaveBeenCalledWith('readfox-static-v2');
    expect(staticCache.match).toHaveBeenCalled();
    expect(cacheStorage.match).not.toHaveBeenCalled();
  });
});
