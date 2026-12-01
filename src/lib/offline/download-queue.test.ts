import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DownloadedBook, DownloadBookOptions } from './books';

const storage = vi.hoisted(() => ({
  downloadBook: vi.fn(),
  getDownloadedBook: vi.fn(),
  removeDownloadedBook: vi.fn(),
}));
vi.mock('./books', () => storage);

import { getOfflineIdentityVersion, setOfflineUser } from './identity';
import {
  autoEnqueueBookDownload,
  DOWNLOAD_FINISH_MS,
  enqueueBookDownload,
  getBookDownloadState,
  hydrateBookDownload,
  removeBookDownload,
  subscribeBookDownloads,
} from './download-queue';

const target = { id: 'a', language: 'en', lessonCount: 2 };
const book = { lessons: [{ id: 'one' }, { id: 'two' }] } as DownloadedBook;
const state = (id = 'a', language = 'en', user = 'alice') =>
  getBookDownloadState(user, language, id);
const tick = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  setOfflineUser(null);
  setOfflineUser('alice');
  vi.stubGlobal('navigator', { onLine: true });
  storage.getDownloadedBook.mockResolvedValue(undefined);
  storage.downloadBook.mockResolvedValue(book);
  storage.removeDownloadedBook.mockResolvedValue(undefined);
});
afterEach(async () => {
  setOfflineUser(null);
  await tick();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('global book download queue', () => {
  it('deduplicates jobs and downloads one book at a time across languages', async () => {
    const first = deferred<DownloadedBook>();
    storage.downloadBook.mockReturnValueOnce(first.promise);
    const a = enqueueBookDownload(target);
    expect(enqueueBookDownload(target)).toBe(a);
    const b = enqueueBookDownload({ ...target, language: 'fr' });
    expect(state('a', 'fr').status).toBe('queued');
    await tick();
    expect(storage.downloadBook).toHaveBeenCalledTimes(1);
    expect(state().status).toBe('downloading');
    first.resolve(book);
    await Promise.all([a, b]);
    expect(storage.downloadBook).toHaveBeenCalledTimes(2);
    expect(state().status).toBe('downloaded');
    expect(state('a', 'fr').status).toBe('downloaded');
  });

  it('publishes progress, survives subscriber unmount and clears the finish animation', async () => {
    const first = deferred<DownloadedBook>();
    storage.downloadBook.mockImplementation((_target, options: DownloadBookOptions) => {
      options.onProgress?.(1, 2);
      return first.promise;
    });
    const listener = vi.fn();
    const unsubscribe = subscribeBookDownloads(listener);
    const task = enqueueBookDownload(target);
    await tick();
    expect(state()).toMatchObject({ status: 'downloading', done: 1, total: 2 });
    expect(listener).toHaveBeenCalled();
    unsubscribe();
    const options = storage.downloadBook.mock.calls[0][1] as DownloadBookOptions;
    expect(options.signal?.aborted).toBe(false);
    first.resolve(book);
    await task;
    expect(state()).toMatchObject({ status: 'downloaded', justFinished: true, done: 2, total: 2 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(state().justFinished).toBe(true);
    await vi.advanceTimersByTimeAsync(DOWNLOAD_FINISH_MS - 1000);
    expect(state().justFinished).toBe(false);
  });

  it.each([null, 'bob'])(
    'resets on identity change to %s and fences late progress',
    async (user) => {
      const first = deferred<DownloadedBook>();
      storage.downloadBook.mockReturnValueOnce(first.promise);
      const a = enqueueBookDownload(target).catch((error) => error);
      const b = enqueueBookDownload({ ...target, id: 'b' }).catch((error) => error);
      await tick();
      const options = storage.downloadBook.mock.calls[0][1] as DownloadBookOptions;
      setOfflineUser(user);
      expect(options.signal?.aborted).toBe(true);
      expect(state().status).toBe('idle');
      expect((await b).name).toBe('AbortError');
      setOfflineUser('alice');
      options.onProgress?.(2, 2);
      first.resolve(book);
      expect((await a).name).toBe('AbortError');
      expect(state().status).toBe('idle');
      expect(storage.downloadBook).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps the next account behind the canceled active job until it settles', async () => {
    const first = deferred<DownloadedBook>();
    storage.downloadBook.mockReturnValueOnce(first.promise);
    const a = enqueueBookDownload(target).catch(() => {});
    await tick();
    setOfflineUser('bob');
    const b = enqueueBookDownload(target);
    await tick();
    expect(storage.downloadBook).toHaveBeenCalledTimes(1);
    first.resolve(book);
    await Promise.all([a, b]);
    expect(state('a', 'en', 'bob').status).toBe('downloaded');
  });

  it('continues after failure and lets a failed book retry', async () => {
    storage.downloadBook.mockRejectedValueOnce(new Error('quota'));
    const first = enqueueBookDownload(target);
    const second = enqueueBookDownload({ ...target, id: 'b' });
    await expect(first).rejects.toThrow('quota');
    await second;
    expect(state().status).toBe('idle');
    await enqueueBookDownload(target);
    expect(state().status).toBe('downloaded');
  });

  it('hydrates saved books without redownloading or playing the finish animation', async () => {
    storage.getDownloadedBook.mockResolvedValue(book);
    await hydrateBookDownload('alice', 'en', 'a');
    expect(state()).toMatchObject({ status: 'downloaded', justFinished: false });
    await enqueueBookDownload(target);
    expect(storage.downloadBook).not.toHaveBeenCalled();
  });

  it('skips persisted books even when no view has hydrated their status', async () => {
    storage.getDownloadedBook.mockResolvedValue(book);
    await enqueueBookDownload(target);
    expect(state()).toMatchObject({ status: 'downloaded', justFinished: false });
    expect(storage.downloadBook).not.toHaveBeenCalled();
  });

  it('clears completion timers when the account signs out', async () => {
    await enqueueBookDownload(target);
    expect(vi.getTimerCount()).toBe(1);
    setOfflineUser(null);
    expect(vi.getTimerCount()).toBe(0);
    setOfflineUser('alice');
    expect(state()).toMatchObject({ status: 'idle', justFinished: false });
  });

  it('prevents late hydration from overwriting a completed removal', async () => {
    const cached = deferred<DownloadedBook>();
    storage.getDownloadedBook.mockReturnValueOnce(cached.promise);
    const hydration = hydrateBookDownload('alice', 'en', 'a');
    await enqueueBookDownload(target);
    await removeBookDownload(target);
    cached.resolve(book);
    await hydration;
    await vi.advanceTimersByTimeAsync(DOWNLOAD_FINISH_MS);
    expect(state().status).toBe('idle');
    expect(storage.removeDownloadedBook).toHaveBeenCalledWith('alice', 'en', 'a');
  });

  it('restores downloaded status when removal fails', async () => {
    await enqueueBookDownload(target);
    storage.removeDownloadedBook.mockRejectedValueOnce(new Error('storage'));
    await expect(removeBookDownload(target)).rejects.toThrow('storage');
    expect(state()).toMatchObject({ status: 'downloaded', justFinished: false });
  });

  it('auto-enqueues only online without Data Saver and under the original identity', async () => {
    const version = getOfflineIdentityVersion();
    autoEnqueueBookDownload(target, 'alice', version);
    await tick();
    expect(state().status).toBe('downloaded');
    for (const navigator of [{ onLine: false }, { onLine: true, connection: { saveData: true } }]) {
      vi.stubGlobal('navigator', navigator);
      autoEnqueueBookDownload({ ...target, id: 'skip' }, 'alice', version);
      expect(state('skip').status).toBe('idle');
    }
    vi.stubGlobal('navigator', { onLine: true });
    setOfflineUser(null);
    setOfflineUser('alice');
    autoEnqueueBookDownload(target, 'alice', version);
    autoEnqueueBookDownload(target, null, getOfflineIdentityVersion());
    expect(state().status).toBe('idle');
  });
});
