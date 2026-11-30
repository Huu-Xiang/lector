import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  tenant: 'alice',
  language: 'en',
  readDownloadedLesson: vi.fn(),
  readDownloadedCollection: vi.fn(),
  readDownloadedLessons: vi.fn(),
}));
vi.mock('./api-base', () => ({ apiFetch: m.apiFetch }));
vi.mock('./language-cache', () => ({
  activeTenantId: () => m.tenant,
  readLanguageCache: () => m.language,
}));
vi.mock('./offline/books', () => ({
  readDownloadedLesson: m.readDownloadedLesson,
  readDownloadedCollection: m.readDownloadedCollection,
  readDownloadedLessons: m.readDownloadedLessons,
}));
import {
  getAllCollections,
  getLesson,
  getLibraryCatalog,
  getReadingFeedCached,
  peekLesson,
} from './data-layer';
import { clearQueryCache, markQueriesStale, wipePersistedQueries } from './query-cache';

const json = (value: unknown) => new Response(JSON.stringify(value));
beforeEach(async () => {
  vi.clearAllMocks();
  m.tenant = 'alice';
  m.language = 'en';
  const storage = new Map<string, string>();
  vi.stubGlobal('window', {
    location: { pathname: '/' },
    dispatchEvent: () => true,
    localStorage: {
      get length() {
        return storage.size;
      },
      key: (i: number) => [...storage.keys()][i] ?? null,
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
      removeItem: (k: string) => storage.delete(k),
    },
  });
  await wipePersistedQueries();
});
afterEach(() => {
  clearQueryCache();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('scoped persistent data helpers', () => {
  it('shows the saved Discover catalog/feed immediately while refresh is pending and separates accounts', async () => {
    m.apiFetch.mockImplementation(async (path: string) =>
      json(
        path.includes('/catalog')
          ? { books: [{ slug: m.tenant, added: true }] }
          : { articles: [{ id: m.tenant }] },
      ),
    );
    await getLibraryCatalog('en');
    await getReadingFeedCached('en', 'news');
    clearQueryCache();
    const finish: (() => void)[] = [];
    m.apiFetch.mockImplementation(
      (path: string) =>
        new Promise<Response>((resolve) =>
          finish.push(() =>
            resolve(json(path.includes('/catalog') ? { books: [] } : { articles: [] })),
          ),
        ),
    );
    await expect(getLibraryCatalog('en')).resolves.toEqual([{ slug: 'alice', added: true }]);
    await expect(getReadingFeedCached('en', 'news')).resolves.toEqual([{ id: 'alice' }]);
    finish.forEach((done) => done());
    clearQueryCache();
    m.tenant = 'bob';
    m.apiFetch.mockResolvedValue(json({ books: [{ slug: 'bob', added: false }] }));
    await expect(getLibraryCatalog('en')).resolves.toEqual([{ slug: 'bob', added: false }]);
  });

  it('seeds evicted downloaded chapters before a slow network response and still revalidates', async () => {
    m.readDownloadedLesson.mockResolvedValue({ id: 'downloaded', textContent: 'All chapter text' });
    let finish!: (value: Response) => void;
    m.apiFetch.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    await expect(getLesson('downloaded')).resolves.toMatchObject({
      textContent: 'All chapter text',
    });
    expect(peekLesson('downloaded')?.textContent).toBe('All chapter text');
    expect(m.apiFetch).toHaveBeenCalledTimes(1);
    finish(json({ id: 'downloaded', textContent: 'Fresh text' }));
  });

  it('does not start an old-account request after manifest seeding waits across a user switch', async () => {
    let finish!: (value: unknown) => void;
    m.readDownloadedLesson.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const read = getLesson('old');
    m.tenant = 'bob';
    finish({ id: 'old', textContent: 'Private' });
    await expect(read).rejects.toMatchObject({ name: 'AbortError' });
    expect(m.apiFetch).not.toHaveBeenCalled();
    expect(peekLesson('old')).toBeUndefined();
  });

  it('a deferred English refresh keeps its language after switching to French', async () => {
    vi.useFakeTimers();
    m.apiFetch.mockResolvedValue(json([]));
    await getAllCollections();
    markQueriesStale({ tenant: 'alice', language: 'en', scope: 'collections' });
    m.language = 'fr';
    await vi.advanceTimersByTimeAsync(5000);
    expect(m.apiFetch.mock.calls.map(([path]) => path)).toEqual([
      '/api/collections?language=en',
      '/api/collections?language=en',
    ]);
  });
});
