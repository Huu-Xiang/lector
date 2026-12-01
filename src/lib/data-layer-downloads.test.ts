import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), downloadBook: vi.fn(), language: 'en' }));
vi.mock('./api-base', () => ({ apiFetch: mocks.apiFetch }));
vi.mock('./language-cache', () => ({
  activeTenantId: () => 'alice',
  readLanguageCache: () => mocks.language,
}));
vi.mock('./offline/books', () => ({
  downloadBook: mocks.downloadBook,
  getDownloadedBook: async () => undefined,
  readDownloadedCollection: vi.fn(),
  readDownloadedLesson: vi.fn(),
  readDownloadedLessons: vi.fn(),
}));

import {
  addLibraryBook,
  addReadingFeedArticle,
  createStandaloneLesson,
  importEpub,
} from './data-layer';
import { setOfflineUser } from './offline/identity';
import { getBookDownloadState } from './offline/download-queue';

const tick = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  mocks.language = 'en';
  setOfflineUser(null);
  setOfflineUser('alice');
  vi.stubGlobal('navigator', { onLine: true });
  mocks.downloadBook.mockResolvedValue({ lessons: [{ id: 'lesson' }] });
});
afterEach(async () => {
  setOfflineUser(null);
  await tick();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('library additions automatically use the global queue', () => {
  it('queues Free Books and Daily Feed articles after successful claims', async () => {
    mocks.apiFetch.mockImplementation(async () => json({ collectionId: 'book' }));
    await addLibraryBook('fr', 'candide');
    await tick();
    expect(getBookDownloadState('alice', 'fr', 'book').status).toBe('downloaded');
    await addReadingFeedArticle('feed');
    await tick();
    expect(getBookDownloadState('alice', 'en', 'book').status).toBe('downloaded');
    expect(mocks.downloadBook).toHaveBeenCalledTimes(2);
  });

  it('queues EPUB and standalone URL/paste/markdown imports after lessons exist', async () => {
    mocks.apiFetch.mockResolvedValueOnce(json({ collectionId: 'epub' }));
    await importEpub(new File(['epub'], 'book.epub'));
    await tick();
    expect(getBookDownloadState('alice', 'en', 'epub').status).toBe('downloaded');
    mocks.apiFetch
      .mockResolvedValueOnce(json({ id: 'text' }))
      .mockResolvedValueOnce(json({ id: 'lesson' }));
    await createStandaloneLesson({ title: 'Text', author: 'A', textContent: 'Article' });
    await tick();
    expect(getBookDownloadState('alice', 'en', 'text').status).toBe('downloaded');
    expect(mocks.downloadBook).toHaveBeenCalledTimes(2);
  });

  it('never queues a rejected addition', async () => {
    mocks.apiFetch.mockImplementation(async () => json({ error: 'plan_limit' }, 429));
    await expect(addLibraryBook('en', 'book')).rejects.toThrow('plan_limit');
    await expect(addReadingFeedArticle('feed')).rejects.toThrow('plan_limit');
    await expect(importEpub(new File(['epub'], 'book.epub'))).rejects.toThrow('plan_limit');
    await tick();
    expect(mocks.downloadBook).not.toHaveBeenCalled();
  });

  it('keeps the captured import language and rejects a claim completed under another session', async () => {
    mocks.apiFetch.mockImplementationOnce(async () => {
      mocks.language = 'fr';
      return json({ collectionId: 'original' });
    });
    await addReadingFeedArticle('feed');
    await tick();
    expect(getBookDownloadState('alice', 'en', 'original').status).toBe('downloaded');
    mocks.apiFetch.mockImplementationOnce(async () => {
      setOfflineUser(null);
      setOfflineUser('alice');
      return json({ collectionId: 'late' });
    });
    await addLibraryBook('en', 'book');
    await tick();
    expect(getBookDownloadState('alice', 'en', 'late').status).toBe('idle');
    expect(mocks.downloadBook).toHaveBeenCalledTimes(1);
  });

  it('does not turn an offline-storage failure into an import failure', async () => {
    mocks.apiFetch.mockResolvedValue(json({ collectionId: 'book' }));
    mocks.downloadBook.mockRejectedValue(new Error('quota'));
    await expect(addLibraryBook('en', 'book')).resolves.toBe('book');
    await tick();
    expect(getBookDownloadState('alice', 'en', 'book').status).toBe('idle');
  });
});
