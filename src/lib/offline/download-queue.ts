import type { Collection } from '@/types';
import { downloadBook, getDownloadedBook, removeDownloadedBook } from './books';
import { getOfflineIdentityVersion, getOfflineUser, subscribeOfflineIdentity } from './identity';

export type DownloadTarget = Pick<Collection, 'id' | 'language'> & { lessonCount?: number };
export type BookDownloadState = {
  status: 'idle' | 'queued' | 'downloading' | 'downloaded' | 'removing';
  done: number;
  total: number;
  justFinished: boolean;
};

export const IDLE_DOWNLOAD: BookDownloadState = {
  status: 'idle',
  done: 0,
  total: 0,
  justFinished: false,
};
export const DOWNLOAD_FINISH_MS = 1300;

type Entry = {
  state: BookDownloadState;
  revision: number;
  hydration?: Promise<void>;
  operation?: Promise<void>;
  timer?: ReturnType<typeof setTimeout>;
};
type Job = {
  target: DownloadTarget;
  userId: string;
  version: number;
  entry: Entry;
  resolve: () => void;
  reject: (error: unknown) => void;
};
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
const jobs: Job[] = [];
let running = false;
let activeController: AbortController | undefined;

const key = (userId: string, language: string, id: string) =>
  JSON.stringify([userId, language, id]);
const canceled = () => new DOMException('Book download canceled', 'AbortError');
const emit = () => listeners.forEach((listener) => listener());
const current = (userId: string, version: number) =>
  getOfflineUser() === userId && getOfflineIdentityVersion() === version;

subscribeOfflineIdentity(() => {
  activeController?.abort();
  jobs.splice(0).forEach((job) => job.reject(canceled()));
  entries.forEach((entry) => clearTimeout(entry.timer));
  entries.clear();
  queueMicrotask(emit);
});

export function subscribeBookDownloads(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getBookDownloadState(
  userId: string | null,
  language: string,
  id: string,
): BookDownloadState {
  if (!userId || userId !== getOfflineUser()) return IDLE_DOWNLOAD;
  return entries.get(key(userId, language, id))?.state ?? IDLE_DOWNLOAD;
}

function entryFor(userId: string, language: string, id: string): Entry {
  const idKey = key(userId, language, id);
  let entry = entries.get(idKey);
  if (!entry) {
    entry = { state: IDLE_DOWNLOAD, revision: 0 };
    entries.set(idKey, entry);
  }
  return entry;
}

function update(entry: Entry, state: BookDownloadState) {
  entry.revision++;
  entry.state = state;
  emit();
}

export function hydrateBookDownload(userId: string, language: string, id: string): Promise<void> {
  if (getOfflineUser() !== userId) return Promise.resolve();
  const version = getOfflineIdentityVersion();
  const entry = entryFor(userId, language, id);
  if (entry.state.status !== 'idle') return Promise.resolve();
  const revision = entry.revision;
  return (entry.hydration ??= getDownloadedBook(userId, language, id)
    .then((book) => {
      if (
        current(userId, version) &&
        entry.revision === revision &&
        entry.state.status === 'idle' &&
        book
      ) {
        update(entry, {
          status: 'downloaded',
          done: book.lessons.length,
          total: book.lessons.length,
          justFinished: false,
        });
      }
    })
    .catch(() => {}));
}

async function drain() {
  if (running) return;
  running = true;
  try {
    while (jobs.length) {
      const job = jobs.shift()!;
      const { entry, userId, version, target } = job;
      const controller = new AbortController();
      activeController = controller;
      try {
        if (!current(userId, version)) throw canceled();
        const saved = await getDownloadedBook(userId, target.language!, target.id);
        if (!current(userId, version)) throw canceled();
        if (saved) {
          update(entry, {
            status: 'downloaded',
            done: saved.lessons.length,
            total: saved.lessons.length,
            justFinished: false,
          });
        } else {
          update(entry, { ...entry.state, status: 'downloading' });
          const book = await downloadBook(target, {
            signal: controller.signal,
            onProgress: (done, total) => {
              if (current(userId, version))
                update(entry, { status: 'downloading', done, total, justFinished: false });
            },
          });
          if (!current(userId, version)) throw canceled();
          update(entry, {
            status: 'downloaded',
            done: book.lessons.length,
            total: book.lessons.length,
            justFinished: true,
          });
          entry.timer = setTimeout(() => {
            if (current(userId, version)) update(entry, { ...entry.state, justFinished: false });
          }, DOWNLOAD_FINISH_MS);
        }
        job.resolve();
      } catch (error) {
        if (current(userId, version)) update(entry, IDLE_DOWNLOAD);
        job.reject(error);
      } finally {
        entry.operation = undefined;
        activeController = undefined;
      }
    }
  } finally {
    running = false;
  }
}

export function enqueueBookDownload(target: DownloadTarget): Promise<void> {
  const userId = getOfflineUser();
  if (!userId || !target.language) return Promise.reject(canceled());
  const entry = entryFor(userId, target.language, target.id);
  if (entry.operation) return entry.operation;
  if (entry.state.status === 'downloaded' || entry.state.status === 'removing')
    return Promise.resolve();
  entry.operation = new Promise<void>((resolve, reject) => {
    jobs.push({ target, userId, version: getOfflineIdentityVersion(), entry, resolve, reject });
  });
  update(entry, { status: 'queued', done: 0, total: target.lessonCount ?? 0, justFinished: false });
  void drain();
  return entry.operation;
}

export function autoEnqueueBookDownload(
  target: DownloadTarget,
  userId: string | null,
  version: number,
): void {
  const connection =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
      : undefined;
  if (
    !userId ||
    !current(userId, version) ||
    typeof navigator === 'undefined' ||
    !navigator.onLine ||
    connection?.saveData
  )
    return;
  void enqueueBookDownload(target).catch(() => {});
}

export async function removeBookDownload(target: DownloadTarget): Promise<void> {
  const userId = getOfflineUser();
  if (!userId || !target.language) return;
  const version = getOfflineIdentityVersion();
  const entry = entryFor(userId, target.language, target.id);
  if (entry.operation || entry.state.status !== 'downloaded') return;
  const previous = entry.state;
  clearTimeout(entry.timer);
  update(entry, { ...previous, status: 'removing', justFinished: false });
  try {
    await removeDownloadedBook(userId, target.language, target.id);
    if (current(userId, version)) {
      entry.hydration = undefined;
      update(entry, IDLE_DOWNLOAD);
    }
  } catch (error) {
    if (current(userId, version)) update(entry, { ...previous, justFinished: false });
    throw error;
  }
}
