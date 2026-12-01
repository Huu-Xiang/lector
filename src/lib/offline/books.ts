import { purgeTtsAudio } from './tts-audio';
import { bundledCover, privateAssetPath, imageBlob } from '../native-assets';
import { isLocalNative } from '../native-session';
import { readNativeImage, writeNativeImage, removeNativeImages } from './native-images';
import { apiBase, apiFetch } from '@/lib/api-base';
import type { Collection, Lesson, LessonSummary } from '@/types';
import {
  deleteOfflineRecord,
  deleteOfflineRecords,
  listOfflineRecords,
  readOfflineRecord,
  writeOfflineRecord,
} from './idb';
import { getOfflineIdentityVersion, getOfflineUser } from './identity';
import type { OfflineLesson } from './store';

export interface DownloadedBook {
  userId: string;
  language: string;
  collection: Collection;
  summaries: LessonSummary[];
  lessons: Lesson[];
  assets: string[];
  cacheName: string;
  downloadedAt: string;
}

export interface DownloadBookOptions {
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

const CACHE_PREFIX = 'readfox-book-';
let generation = 0;
const activePurges = new Set<Set<string>>();
let loadersPromise: Promise<typeof import('@/lib/data-layer')> | undefined;
const downloads = new Map<
  string,
  { controller: AbortController; promise: Promise<DownloadedBook> }
>();

function key(userId: string, language: string, collectionId: string): string {
  return JSON.stringify([userId, language, collectionId]);
}

function abortError(): DOMException {
  return new DOMException('Book download canceled', 'AbortError');
}

function assertActive(
  userId: string,
  epoch: number,
  signal?: AbortSignal,
  identityVersion?: number,
): void {
  if (
    getOfflineUser() !== userId ||
    generation !== epoch ||
    signal?.aborted ||
    (identityVersion !== undefined && identityVersion !== getOfflineIdentityVersion())
  )
    throw abortError();
}

export function assetAddress(source: string): { url: string; apiPath?: string } | null {
  const origin = typeof location === 'undefined' ? 'http://localhost:3456' : location.origin;
  try {
    const privatePath = privateAssetPath(source);
    if (privatePath) return { url: new URL(privatePath, apiBase()).href, apiPath: privatePath };
    if (bundledCover(source)) return { url: new URL(source, 'capacitor://localhost').href };
    const url = new URL(source, origin);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    const apiOrigin = new URL(apiBase()).origin;
    if (source.startsWith('/api/assets/')) {
      return { url: new URL(source, apiBase()).href, apiPath: source };
    }
    if (url.origin === apiOrigin && url.pathname.startsWith('/api/assets/')) {
      return { url: url.href, apiPath: `${url.pathname}${url.search}` };
    }
    return { url: url.href };
  } catch {
    return null;
  }
}

async function imageSources(collection: Collection, lessons: Lesson[]): Promise<string[]> {
  const { fromMarkdown } = await import('mdast-util-from-markdown');
  const sources = new Set<string>();
  if (collection.coverUrl) sources.add(collection.coverUrl);
  for (const lesson of lessons) {
    const tree = fromMarkdown(lesson.textContent);
    const definitions = new Map<string, string>();
    const references: string[] = [];
    function visit(node: {
      type: string;
      url?: string;
      identifier?: string;
      children?: typeof tree.children;
    }) {
      if (node.type === 'image' && node.url) sources.add(node.url);
      if (node.type === 'definition' && node.identifier && node.url)
        definitions.set(node.identifier, node.url);
      if (node.type === 'imageReference' && node.identifier) references.push(node.identifier);
      node.children?.forEach(visit);
    }
    visit(tree);
    for (const reference of references) {
      const url = definitions.get(reference);
      if (url) sources.add(url);
    }
  }
  return [...sources];
}

async function listBooks(userId: string, language?: string): Promise<DownloadedBook[]> {
  const epoch = generation;
  const identityVersion = getOfflineIdentityVersion();
  if (getOfflineUser() !== userId) return [];
  const entries = await listOfflineRecords<DownloadedBook>('books');
  if (
    getOfflineUser() !== userId ||
    generation !== epoch ||
    identityVersion !== getOfflineIdentityVersion()
  )
    return [];
  return entries
    .map(({ value }) => value)
    .filter((book) => book.userId === userId && (!language || book.language === language));
}

export async function getDownloadedBook(
  userId: string,
  language: string,
  collectionId: string,
): Promise<DownloadedBook | undefined> {
  const epoch = generation;
  const identityVersion = getOfflineIdentityVersion();
  if (getOfflineUser() !== userId) return undefined;
  const book = await readOfflineRecord<DownloadedBook>(
    'books',
    key(userId, language, collectionId),
  );
  if (
    getOfflineUser() !== userId ||
    epoch !== generation ||
    identityVersion !== getOfflineIdentityVersion()
  )
    return undefined;
  return book?.userId === userId && book.language === language ? book : undefined;
}

export async function readDownloadedLesson(userId: string, language: string, id: string) {
  return (await listBooks(userId, language))
    .flatMap((book) => book.lessons)
    .find((lesson) => lesson.id === id);
}

export async function readDownloadedCollection(userId: string, language: string, id: string) {
  return (await getDownloadedBook(userId, language, id))?.collection;
}

export async function readDownloadedLessons(userId: string, language: string, id: string) {
  return (await getDownloadedBook(userId, language, id))?.summaries;
}

export async function downloadedOfflineLessons(userId: string): Promise<OfflineLesson[]> {
  return (await listBooks(userId)).flatMap((book) =>
    book.lessons.map((lesson) => ({
      userId,
      id: lesson.id,
      title: lesson.title,
      language: book.language,
      text: lesson.textContent,
      openedAt: book.downloadedAt,
    })),
  );
}

export async function downloadBook(
  collection: Pick<Collection, 'id' | 'language'>,
  options: DownloadBookOptions = {},
): Promise<DownloadedBook> {
  const userId = getOfflineUser();
  if (!userId) throw abortError();
  const epoch = generation;
  const identityVersion = getOfflineIdentityVersion();
  const loaders = await (loadersPromise ??= import('@/lib/data-layer'));
  const check = (signal?: AbortSignal) => assertActive(userId, epoch, signal, identityVersion);
  check(options.signal);
  const language = collection.language ?? loaders.getActiveLanguage();
  const id = key(userId, language, collection.id);
  const existing = downloads.get(id);
  if (existing) return existing.promise;
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  if (options.signal?.aborted) controller.abort();
  const { signal } = controller;
  const cacheName = `${CACHE_PREFIX}${encodeURIComponent(id)}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  activePurges.forEach((protectedCaches) => protectedCaches.add(cacheName));
  const promise = (async () => {
    let written = false;
    let mirroredLessonIds: string[] = [];
    let previous: DownloadedBook | undefined;
    try {
      check(signal);
      const fresh = { fresh: true, signal, language };
      const current = await loaders.getCollection(collection.id, fresh);
      check(signal);
      if (!current || (current.language && current.language !== language))
        throw new Error('Book unavailable');
      const summaries = await loaders.getLessonsForCollection(collection.id, fresh);
      check(signal);
      if (!summaries.length) throw new Error('Book has no chapters');
      options.onProgress?.(0, summaries.length);
      const lessons: Lesson[] = [];
      for (const summary of summaries) {
        const lesson = await loaders.getLesson(summary.id, fresh);
        check(signal);
        if (
          !lesson ||
          lesson.collectionId !== collection.id ||
          (lesson.language && lesson.language !== language)
        ) {
          throw new Error('Chapter unavailable');
        }
        lessons.push(lesson);
        options.onProgress?.(lessons.length, summaries.length);
      }
      const addresses = (await imageSources(current, lessons)).map((source) => {
        const address = assetAddress(source);
        if (!address) throw new Error('Unsupported book image');
        return address;
      });
      if (addresses.length && typeof caches === 'undefined' && !isLocalNative())
        throw new Error('Offline image storage unavailable');
      const cache =
        typeof caches === 'undefined' || isLocalNative() ? null : await caches.open(cacheName);
      for (const address of addresses) {
        check(signal);
        const response = address.apiPath
          ? await apiFetch(address.apiPath, { signal })
          : await fetch(address.url, { signal, credentials: 'omit', redirect: 'error' });
        check(signal);
        if (!response.ok || response.type === 'opaque')
          throw new Error('Could not download book image');
        if (isLocalNative()) {
          await writeNativeImage(cacheName, address.url, await imageBlob(response));
        } else await cache!.put(address.url, response);
        check(signal);
      }
      check(signal);
      const book: DownloadedBook = {
        userId,
        language,
        collection: current,
        summaries,
        lessons,
        assets: addresses.map(({ url }) => url),
        cacheName,
        downloadedAt: new Date().toISOString(),
      };
      previous = await getDownloadedBook(userId, language, collection.id);
      check(signal);
      written = await writeOfflineRecord('books', id, book);
      if (!written) throw new Error('Offline book storage unavailable');
      check(signal);
      mirroredLessonIds = lessons.map((lesson) => lesson.id);
      const { mirrorDownloadedLessons } = await import('./sync');
      await mirrorDownloadedLessons(userId, () => check(signal));
      check(signal);
      if (previous) await removeNativeImages(previous.cacheName);
      if (previous && typeof caches !== 'undefined') await caches.delete(previous.cacheName);
      return book;
    } catch (error) {
      if (written) {
        await deleteOfflineRecord('books', id);
        if (
          previous &&
          getOfflineUser() === userId &&
          generation === epoch &&
          identityVersion === getOfflineIdentityVersion()
        ) {
          await writeOfflineRecord('books', id, previous);
        }
      }
      await removeNativeImages(cacheName);
      if (typeof caches !== 'undefined') await caches.delete(cacheName);
      if (
        mirroredLessonIds.length &&
        getOfflineUser() === userId &&
        identityVersion === getOfflineIdentityVersion()
      ) {
        const { removeDownloadedLessons } = await import('./sync');
        await removeDownloadedLessons(userId, mirroredLessonIds);
      }
      throw error;
    } finally {
      options.signal?.removeEventListener('abort', onAbort);
      downloads.delete(id);
    }
  })();
  downloads.set(id, { controller, promise });
  return promise;
}

export async function removeDownloadedBook(
  userId: string,
  language: string,
  collectionId: string,
): Promise<void> {
  const id = key(userId, language, collectionId);
  const pending = downloads.get(id);
  pending?.controller.abort();
  await pending?.promise.catch(() => undefined);
  const book = await getDownloadedBook(userId, language, collectionId);
  if (!book) return;
  await deleteOfflineRecord('books', id);
  await removeNativeImages(book.cacheName);
  if (typeof caches !== 'undefined') await caches.delete(book.cacheName);
  const { removeDownloadedLessons } = await import('./sync');
  await removeDownloadedLessons(
    userId,
    book.lessons.map((lesson) => lesson.id),
  );
}

export async function purgeDownloadedBooks(keepUserId?: string): Promise<void> {
  const identityVersion = getOfflineIdentityVersion();
  const userId = getOfflineUser();
  if (keepUserId !== undefined && keepUserId !== userId) return;
  const epoch = ++generation;
  const current = () =>
    generation === epoch &&
    identityVersion === getOfflineIdentityVersion() &&
    userId === getOfflineUser();
  const protectedCaches = new Set<string>();
  activePurges.add(protectedCaches);
  try {
    const pending = [...downloads.values()];
    pending.forEach(({ controller }) => controller.abort());
    await Promise.allSettled(pending.map(({ promise }) => promise));
    if (!current()) return;
    await purgeTtsAudio(keepUserId);
    if (!current()) return;
    const cacheNames = typeof caches === 'undefined' ? [] : await caches.keys();
    if (!current()) return;
    const books = await listOfflineRecords<DownloadedBook>('books');
    if (!current()) return;
    const doomed = new Map(
      books
        .filter(({ value }) => value.userId !== keepUserId)
        .map(({ id, value }) => [id, value.cacheName]),
    );
    await deleteOfflineRecords<DownloadedBook>(
      'books',
      (id, value) => current() && doomed.has(id) && doomed.get(id) === value.cacheName,
    );
    for (const [id, name] of doomed) {
      if (!current()) return;
      if (id) await removeNativeImages(name);
    }
    if (!current() || typeof caches === 'undefined') return;
    const retained = new Set(
      books.filter(({ value }) => value.userId === keepUserId).map(({ value }) => value.cacheName),
    );
    for (const name of cacheNames) {
      if (!current()) return;
      if (name.startsWith(CACHE_PREFIX) && !retained.has(name) && !protectedCaches.has(name)) {
        await caches.delete(name);
      }
    }
  } finally {
    activePurges.delete(protectedCaches);
  }
}

export async function resolveDownloadedAsset(userId: string, source: string): Promise<Blob | null> {
  const address = assetAddress(source);
  if (!address || (typeof caches === 'undefined' && !isLocalNative())) return null;
  const epoch = generation;
  const identityVersion = getOfflineIdentityVersion();
  for (const book of await listBooks(userId)) {
    if (!book.assets.includes(address.url)) continue;
    const nativeBlob = isLocalNative() ? await readNativeImage(book.cacheName, address.url) : null;
    const response =
      !isLocalNative() && typeof caches !== 'undefined'
        ? await (await caches.open(book.cacheName)).match(address.url)
        : null;
    if (
      getOfflineUser() !== userId ||
      generation !== epoch ||
      identityVersion !== getOfflineIdentityVersion()
    )
      return null;
    if (response || nativeBlob) {
      const blob = nativeBlob ?? (await response!.blob());
      return getOfflineUser() === userId &&
        generation === epoch &&
        identityVersion === getOfflineIdentityVersion()
        ? blob
        : null;
    }
  }
  return null;
}
