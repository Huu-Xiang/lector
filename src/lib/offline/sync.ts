import { isNativeApp, readNativeFile, writeNativeFile } from '@/lib/native-app';
import type { Lesson } from '@/types';
import { readWebOfflineFile, writeWebOfflineFile } from './idb';
import { getOfflineIdentityVersion, getOfflineUser, waitForOfflineUser } from './identity';
import {
  OFFLINE_FILE,
  cacheLesson,
  dropLesson,
  emptyOfflineState,
  flushQueue,
  forgetOtherUsers,
  parseOfflineState,
  type OfflineLesson,
  type OfflineState,
} from './store';

export interface OfflineStorageAdapter {
  read: () => Promise<string | null>;
  write: (content: string) => Promise<void>;
}

function defaultAdapter(): OfflineStorageAdapter {
  if (isNativeApp()) {
    return {
      read: () => readNativeFile(OFFLINE_FILE),
      write: (content) => writeNativeFile(OFFLINE_FILE, content),
    };
  }
  return {
    read: readWebOfflineFile,
    write: writeWebOfflineFile,
  };
}

// One chain, so two updates never read the same store and overwrite each other.
let chain: Promise<unknown> = Promise.resolve();

function update<T>(
  change: (state: OfflineState) => Promise<{ state: OfflineState; result: T }>,
  adapter: OfflineStorageAdapter = defaultAdapter(),
  guard: () => void = () => undefined,
) {
  const run = chain.then(async () => {
    guard();
    const state = parseOfflineState(await adapter.read());
    guard();
    const next = await change(state);
    guard();
    await adapter.write(JSON.stringify(next.state));
    guard();
    return next.result;
  });
  chain = run.catch(() => undefined);
  return run;
}

/** Remembers a lesson the user just opened, so it can be read with no connection. */
export async function rememberLesson(
  lesson: Lesson,
  adapter?: OfflineStorageAdapter,
): Promise<void> {
  const originalUser = getOfflineUser();
  const originalVersion = getOfflineIdentityVersion();
  const userId = await waitForOfflineUser(3000);
  if (!userId || (originalUser && originalVersion !== getOfflineIdentityVersion())) return;
  const guard = identityGuard(userId);
  await update(
    async (state) => {
      const { downloadedOfflineLessons } = await import('./books');
      const downloaded = await downloadedOfflineLessons(userId);
      const recent = cacheLesson(state, {
        userId,
        id: lesson.id,
        title: lesson.title,
        language: lesson.language ?? 'en',
        text: lesson.textContent,
        openedAt: new Date().toISOString(),
      });
      const ids = new Set(recent.lessons.map((entry) => entry.id));
      return {
        state: {
          ...recent,
          lessons: [...recent.lessons, ...downloaded.filter((entry) => !ids.has(entry.id))],
        },
        result: undefined,
      };
    },
    adapter,
    guard,
  );
}

/**
 * Reads a cached lesson strictly scoped to the active tenant (`userId + lessonId`).
 * Never returns another account's cached lesson.
 */
export async function readCachedLesson(
  lessonId: string,
  adapter: OfflineStorageAdapter = defaultAdapter(),
): Promise<OfflineLesson | null> {
  const userId = getOfflineUser();
  if (!userId) return null;
  const guard = identityGuard(userId);
  const state = parseOfflineState(await adapter.read());
  try {
    guard();
  } catch {
    return null;
  }
  return state.lessons.find((l) => l.userId === userId && l.id === lessonId) ?? null;
}

/** Drops a lesson the server no longer has. */
export async function forgetLesson(
  lessonId: string,
  adapter?: OfflineStorageAdapter,
): Promise<void> {
  const userId = getOfflineUser();
  if (!userId) return;
  await update(
    async (state) => ({
      state: dropLesson(state, userId, lessonId),
      result: undefined,
    }),
    adapter,
  );
}

/** Removes everything the app keeps for offline reading. Called on sign-out and deletion. */
export async function clearOfflineData(adapter?: OfflineStorageAdapter): Promise<void> {
  await update(async () => ({ state: emptyOfflineState(), result: undefined }), adapter);
}

/** Drops data of other accounts, then sends this account's queued words. */
export async function syncOfflineWords(
  userId: string,
  adapter?: OfflineStorageAdapter,
): Promise<{ saved: number; rejected: number }> {
  const guard = identityGuard(userId);
  const { postQueuedVocab } = await import('@/lib/data-layer');
  guard();
  return update(
    async (state) => {
      const mine = forgetOtherUsers(state, userId);
      const out = await flushQueue(mine, userId, async (word) => {
        guard();
        const result = await postQueuedVocab(word);
        guard();
        return result;
      });
      return { state: out.state, result: { saved: out.saved, rejected: out.rejected } };
    },
    adapter,
    guard,
  );
}

export async function mirrorDownloadedLessons(userId: string, guard: () => void): Promise<void> {
  await update(
    async (state) => {
      const { downloadedOfflineLessons } = await import('./books');
      const downloaded = await downloadedOfflineLessons(userId);
      const ids = new Set(downloaded.map((lesson) => lesson.id));
      return {
        state: {
          ...forgetOtherUsers(state, userId),
          lessons: [
            ...state.lessons.filter((lesson) => lesson.userId === userId && !ids.has(lesson.id)),
            ...downloaded,
          ],
        },
        result: undefined,
      };
    },
    undefined,
    guard,
  );
}

export async function removeDownloadedLessons(userId: string, lessonIds: string[]): Promise<void> {
  const guard = identityGuard(userId);
  await update(
    async (state) => {
      const { downloadedOfflineLessons } = await import('./books');
      const retained = await downloadedOfflineLessons(userId);
      const remove = new Set(lessonIds);
      const retainedIds = new Set(retained.map((lesson) => lesson.id));
      return {
        state: {
          ...state,
          lessons: [
            ...state.lessons.filter(
              (lesson) =>
                lesson.userId !== userId || (!remove.has(lesson.id) && !retainedIds.has(lesson.id)),
            ),
            ...retained,
          ],
        },
        result: undefined,
      };
    },
    undefined,
    guard,
  );
}

function identityGuard(userId: string): () => void {
  const version = getOfflineIdentityVersion();
  return () => {
    if (getOfflineUser() !== userId || getOfflineIdentityVersion() !== version) {
      throw new DOMException('Account changed', 'AbortError');
    }
  };
}

export async function retainOfflineUser(userId: string): Promise<void> {
  await update(
    async (state) => ({ state: forgetOtherUsers(state, userId), result: undefined }),
    undefined,
    identityGuard(userId),
  );
}
