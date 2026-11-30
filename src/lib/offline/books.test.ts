import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Collection, Lesson, LessonSummary } from '@/types';

const memory = vi.hoisted(() => ({
  records: new Map<string, unknown>(),
  files: null as string | null,
  writeAllowed: true,
  onFileWrite: undefined as (() => void) | undefined,
  onList: undefined as (() => Promise<void>) | undefined,
  assetCaches: new Map<string, Map<string, Response>>(),
  getCollection: vi.fn(),
  getLessons: vi.fn(),
  getLesson: vi.fn(),
  apiFetch: vi.fn(),
}));
vi.mock('./idb', () => ({
  readOfflineRecord: async (_store: string, id: string) => memory.records.get(id),
  writeOfflineRecord: async (_store: string, id: string, value: unknown) => {
    if (!memory.writeAllowed) return false;
    memory.records.set(id, value);
    return true;
  },
  deleteOfflineRecord: async (_store: string, id: string) => {
    memory.records.delete(id);
  },
  listOfflineRecords: async () => {
    const snapshot = [...memory.records].map(([id, value]) => ({ id, value }));
    await memory.onList?.();
    return snapshot;
  },
  deleteOfflineRecords: async (
    _store: string,
    predicate: (id: string, value: unknown) => boolean,
  ) => {
    for (const [id, value] of memory.records) if (predicate(id, value)) memory.records.delete(id);
  },
  readWebOfflineFile: async () => memory.files,
  writeWebOfflineFile: async (value: string) => {
    memory.files = value;
    memory.onFileWrite?.();
  },
}));
vi.mock('@/lib/native-app', () => ({
  isNativeApp: () => false,
  readNativeFile: vi.fn(),
  writeNativeFile: vi.fn(),
}));
vi.mock('@/lib/api-base', () => ({
  lectorMode: () => 'selfhost',
  apiBase: () => 'https://api.example',
  apiFetch: memory.apiFetch,
}));
vi.mock('@/lib/data-layer', () => ({
  getActiveLanguage: () => 'en',
  getCollection: memory.getCollection,
  getLessonsForCollection: memory.getLessons,
  getLesson: memory.getLesson,
}));

import {
  downloadBook,
  getDownloadedBook,
  purgeDownloadedBooks,
  readDownloadedCollection,
  readDownloadedLesson,
  readDownloadedLessons,
  removeDownloadedBook,
  resolveDownloadedAsset,
} from './books';
import { setOfflineUser } from './identity';
import { clearOfflineData, rememberLesson } from './sync';

const collection = { id: 'book', language: 'en', title: 'Book', lessonCount: 7 } as Collection;
const lessons = Array.from({ length: 7 }, (_, index) => ({
  id: `chapter-${index}`,
  collectionId: 'book',
  title: `Chapter ${index}`,
  language: 'en',
  sortOrder: index,
  textContent: `Text ${index}`,
})) as Lesson[];
const summaries = lessons.map((lesson) => ({ ...lesson })) as LessonSummary[];

beforeEach(async () => {
  await purgeDownloadedBooks();
  memory.records.clear();
  memory.files = null;
  memory.writeAllowed = true;
  memory.onFileWrite = undefined;
  memory.onList = undefined;
  memory.assetCaches.clear();
  vi.clearAllMocks();
  setOfflineUser('alice');
  memory.getCollection.mockResolvedValue(collection);
  memory.getLessons.mockResolvedValue(summaries);
  memory.getLesson.mockImplementation(async (id: string) =>
    lessons.find((lesson) => lesson.id === id),
  );
  memory.apiFetch.mockResolvedValue(new Response('image'));
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('image')),
  );
  vi.stubGlobal('caches', {
    keys: async () => [...memory.assetCaches.keys()],
    delete: async (name: string) => memory.assetCaches.delete(name),
    open: async (name: string) => {
      if (!memory.assetCaches.has(name)) memory.assetCaches.set(name, new Map());
      const cache = memory.assetCaches.get(name)!;
      return {
        put: async (url: string, response: Response) => {
          cache.set(url, response.clone());
        },
        match: async (url: string) => cache.get(url)?.clone(),
      };
    },
  });
});
afterEach(async () => {
  await purgeDownloadedBooks();
  vi.unstubAllGlobals();
});

describe('complete offline book downloads', () => {
  it('persists fresh chapters, exposes fallback reads, and removes its manifest and launcher chapters', async () => {
    const onProgress = vi.fn();
    await downloadBook(collection, { onProgress });
    expect(onProgress.mock.calls).toEqual(Array.from({ length: 8 }, (_, index) => [index, 7]));
    expect(memory.getCollection).toHaveBeenCalledWith(
      'book',
      expect.objectContaining({ fresh: true, signal: expect.any(AbortSignal) }),
    );
    expect((await getDownloadedBook('alice', 'en', 'book'))?.lessons).toEqual(lessons);
    expect(await readDownloadedCollection('alice', 'en', 'book')).toEqual(collection);
    expect(await readDownloadedLessons('alice', 'en', 'book')).toEqual(summaries);
    expect(await readDownloadedLesson('alice', 'en', 'chapter-6')).toEqual(lessons[6]);
    expect(await readDownloadedLesson('alice', 'fr', 'chapter-6')).toBeUndefined();
    expect(await getDownloadedBook('bob', 'en', 'book')).toBeUndefined();

    await rememberLesson({ ...lessons[0], id: 'recent' });
    const { parseState } = createRequire(import.meta.url)('../../../ios-app/launcher/logic.js') as {
      parseState: (raw: string) => { version: number; lessons: unknown[]; queue: unknown[] };
    };
    const state = parseState(memory.files!);
    expect(Object.keys(state).sort()).toEqual(['lessons', 'queue', 'version']);
    expect(state.version).toBe(1);
    expect(state.lessons).toHaveLength(8);
    expect(state.lessons[1]).toEqual(
      expect.objectContaining({
        userId: 'alice',
        language: 'en',
        text: expect.any(String),
        openedAt: expect.any(String),
      }),
    );
    await removeDownloadedBook('alice', 'en', 'book');
    expect(await getDownloadedBook('alice', 'en', 'book')).toBeUndefined();
    expect(JSON.parse(memory.files!).lessons.map((lesson: Lesson) => lesson.id)).toEqual([
      'recent',
    ]);
    expect(memory.assetCaches.size).toBe(0);
  });

  it('downloads private cover and inline images and resolves them only for the active owner', async () => {
    memory.getCollection.mockResolvedValue({ ...collection, coverUrl: '/api/assets/cover' });
    memory.getLesson.mockImplementation(async (id: string) => ({
      ...lessons.find((lesson) => lesson.id === id),
      textContent: '![photo](/api/assets/pic) ![public](/library-covers/en/book.webp)',
    }));
    await downloadBook(collection);
    expect(memory.apiFetch).toHaveBeenCalledWith(
      '/api/assets/cover',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(await (await resolveDownloadedAsset('alice', '/api/assets/pic'))?.text()).toBe('image');
    expect(await resolveDownloadedAsset('bob', '/api/assets/pic')).toBeNull();
    setOfflineUser('bob');
    expect(await resolveDownloadedAsset('alice', '/api/assets/pic')).toBeNull();
    await purgeDownloadedBooks('bob');
    expect(memory.records.size).toBe(0);
    expect(memory.assetCaches.size).toBe(0);
  });

  it('extracts reference images, escaped parentheses and angle-bracket URLs with spaces', async () => {
    memory.getLesson.mockImplementation(async (id: string) => ({
      ...lessons.find((lesson) => lesson.id === id),
      textContent:
        '![ref][PHOTO] ![escape](/library-covers/en/a\\(b\\).png) ![space](</library-covers/en/a b.png> "title")\n\n[photo]: /api/assets/ref "Caption"',
    }));
    const book = await downloadBook(collection);
    expect(book.assets).toEqual([
      'http://localhost:3456/library-covers/en/a(b).png',
      'http://localhost:3456/library-covers/en/a%20b.png',
      'https://api.example/api/assets/ref',
    ]);
  });

  it('does not mark a partial chapter failure or quota failure complete', async () => {
    memory.getLesson.mockRejectedValueOnce(new Error('Network failed'));
    await expect(downloadBook(collection)).rejects.toThrow('Network failed');
    expect(memory.records.size).toBe(0);
    expect(memory.files).toBeNull();
    memory.writeAllowed = false;
    await expect(downloadBook(collection)).rejects.toThrow('Offline book storage unavailable');
    expect(memory.records.size).toBe(0);
    expect(memory.assetCaches.size).toBe(0);
    expect(memory.files).toBeNull();
  });

  it('cleans partial image caches after a failed asset fetch', async () => {
    memory.getCollection.mockResolvedValue({ ...collection, coverUrl: '/api/assets/cover' });
    memory.apiFetch.mockResolvedValueOnce(new Response('', { status: 503 }));
    await expect(downloadBook(collection)).rejects.toThrow('Could not download book image');
    expect(memory.records.size).toBe(0);
    expect(memory.assetCaches.size).toBe(0);
  });

  it('deduplicates concurrent downloads and aborts without recording a book', async () => {
    let release!: (lesson: Lesson) => void;
    memory.getLesson.mockImplementationOnce(
      () =>
        new Promise<Lesson>((resolve) => {
          release = resolve;
        }),
    );
    const controller = new AbortController();
    const first = downloadBook(collection, { signal: controller.signal });
    const second = downloadBook(collection);
    await vi.waitFor(() => expect(memory.getLesson).toHaveBeenCalledTimes(1));
    controller.abort();
    release(lessons[0]);
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    await expect(second).rejects.toMatchObject({ name: 'AbortError' });
    expect(memory.records.size).toBe(0);
    expect(memory.files).toBeNull();
  });

  it('rejects a book whose final chapter was removed before download began', async () => {
    memory.getLessons.mockResolvedValue([]);
    await expect(downloadBook(collection)).rejects.toThrow('Book has no chapters');
    expect(memory.records.size).toBe(0);
    expect(memory.assetCaches.size).toBe(0);
  });

  it('does not let an old keep-alice purge delete the newer bob namespace', async () => {
    await downloadBook(collection);
    setOfflineUser('bob');
    const bobBook = await downloadBook(collection);
    setOfflineUser('alice');
    let release!: () => void;
    memory.onList = () => {
      memory.onList = undefined;
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    };
    const oldPurge = purgeDownloadedBooks('alice');
    await vi.waitFor(() => expect(release).toBeDefined());
    setOfflineUser('bob');
    await purgeDownloadedBooks('bob');
    release();
    await oldPurge;
    expect(await getDownloadedBook('bob', 'en', 'book')).toEqual(bobBook);
    expect(memory.assetCaches.has(bobBook.cacheName)).toBe(true);
  });

  it('keeps a new download cache included in a purge snapshot before its manifest completes', async () => {
    let releaseKeys!: () => void;
    let releaseAssets!: (response: Response) => void;
    let releaseList!: () => void;
    vi.spyOn(caches, 'keys').mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        releaseKeys = resolve;
      });
      return [...memory.assetCaches.keys()];
    });
    memory.getCollection.mockResolvedValue({ ...collection, coverUrl: '/api/assets/cover' });
    memory.apiFetch.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          releaseAssets = resolve;
        }),
    );
    const purge = purgeDownloadedBooks('alice');
    await vi.waitFor(() => expect(releaseKeys).toBeDefined());
    const download = downloadBook(collection);
    await vi.waitFor(() => expect(releaseAssets).toBeDefined());
    memory.onList = () => {
      memory.onList = undefined;
      return new Promise<void>((resolve) => {
        releaseList = resolve;
      });
    };
    releaseKeys();
    await vi.waitFor(() => expect(releaseList).toBeDefined());
    releaseAssets(new Response('image'));
    const book = await download;
    releaseList();
    await purge;
    expect(await getDownloadedBook('alice', 'en', 'book')).toEqual(book);
    expect(memory.assetCaches.has(book.cacheName)).toBe(true);
  });

  it('rolls back launcher text when canceled immediately after the native mirror write', async () => {
    const controller = new AbortController();
    memory.onFileWrite = () => {
      controller.abort();
    };
    await expect(downloadBook(collection, { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(memory.records.size).toBe(0);
    expect(JSON.parse(memory.files!).lessons).toEqual([]);
    expect(memory.assetCaches.size).toBe(0);
  });

  it('fences a download that resolves after sign-out and return to the same account', async () => {
    let release!: (lesson: Lesson) => void;
    memory.getLesson.mockImplementationOnce(
      () =>
        new Promise<Lesson>((resolve) => {
          release = resolve;
        }),
    );
    const pending = downloadBook(collection);
    const failed = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(memory.getLesson).toHaveBeenCalledTimes(1));
    setOfflineUser(null);
    const purge = purgeDownloadedBooks();
    setOfflineUser('alice');
    release(lessons[0]);
    await failed;
    await purge;
    await clearOfflineData();
    expect(memory.records.size).toBe(0);
    expect(JSON.parse(memory.files!).lessons).toEqual([]);
  });
});
