import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Lesson } from '@/types';
import { setOfflineUser } from './identity';
import {
  clearOfflineData,
  readCachedLesson,
  rememberLesson,
  type OfflineStorageAdapter,
} from './sync';
import { readWebOfflineFile, writeWebOfflineFile } from './idb';

function memoryAdapter(): OfflineStorageAdapter {
  let raw: string | null = null;
  return {
    read: async () => raw,
    write: async (content) => {
      raw = content;
    },
  };
}

const sampleLesson = {
  id: 'lesson-1',
  title: 'Chapter 1',
  language: 'fr',
  textContent: 'Bonjour le monde.',
} as Lesson;

describe('offline sync & multi-tenant isolation', () => {
  beforeEach(() => {
    setOfflineUser(null);
  });

  it('caches and reads lessons strictly scoped by userId + lessonId', async () => {
    const adapter = memoryAdapter();
    setOfflineUser('user-a');
    await rememberLesson(sampleLesson, adapter);

    const mine = await readCachedLesson('lesson-1', adapter);
    expect(mine?.id).toBe('lesson-1');
    expect(mine?.userId).toBe('user-a');
    expect(mine?.text).toBe('Bonjour le monde.');

    // Switching active user must never return user-a's cached lesson
    setOfflineUser('user-b');
    expect(await readCachedLesson('lesson-1', adapter)).toBeNull();
  });

  it('supports synthetic local tenant for selfhost and clears all data on clearOfflineData', async () => {
    const adapter = memoryAdapter();
    setOfflineUser('local');
    await rememberLesson(sampleLesson, adapter);
    expect((await readCachedLesson('lesson-1', adapter))?.userId).toBe('local');

    await clearOfflineData(adapter);
    expect(await readCachedLesson('lesson-1', adapter)).toBeNull();
  });

  it('rejects a late remembered write after sign-out and return to the same user', async () => {
    let release!: (raw: string | null) => void;
    const write = vi.fn(async () => undefined);
    const adapter: OfflineStorageAdapter = {
      read: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
      write,
    };
    setOfflineUser('user-a');
    const pending = rememberLesson(sampleLesson, adapter);
    await vi.waitFor(() => expect(release).toBeDefined());
    setOfflineUser(null);
    setOfflineUser('user-a');
    release(null);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(write).not.toHaveBeenCalled();
  });

  it('does not return a cached read from a previous identity lifetime', async () => {
    let release!: (raw: string | null) => void;
    setOfflineUser('user-a');
    const pending = readCachedLesson('lesson-1', {
      read: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
      write: async () => undefined,
    });
    setOfflineUser(null);
    setOfflineUser('user-a');
    release(
      JSON.stringify({ version: 1, lessons: [{ userId: 'user-a', id: 'lesson-1' }], queue: [] }),
    );
    expect(await pending).toBeNull();
  });

  it('degrades gracefully when indexedDB is unavailable', async () => {
    expect(await readWebOfflineFile()).toBeNull();
    await expect(writeWebOfflineFile('{}')).resolves.toBeUndefined();
  });
});
