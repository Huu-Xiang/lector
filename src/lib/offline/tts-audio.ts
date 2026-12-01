import { apiFetch } from '@/lib/api-base';
import { getLanguageConfig, isValidLanguageCode } from '@/lib/languages';
import { extractListenSentences } from '@/components/ListenAlong/browser-tts-player';
import { getOfflineUser, getOfflineIdentityVersion } from './identity';

export type VoiceGender = 'female' | 'male';
export type TtsFallbackReason = 'quota' | 'unavailable' | 'offline' | 'no_audio';
export class TtsFallbackError extends Error {
  constructor(public readonly reason: TtsFallbackReason) {
    super(reason);
    this.name = 'TtsFallbackError';
  }
}
const CACHE_NAME = 'readfox-tts-audio-v1';
const MANIFEST_KEY = 'readfox-book-audio-manifest-v1';
const memory = new Map<string, Blob>();
export function ttsAudioKey(text: string, language: string, voiceGender: VoiceGender): string {
  return `https://readfox.invalid/tts/${encodeURIComponent(JSON.stringify([getOfflineUser(), language, voiceGender, text.replace(/\s+/g, ' ').trim()]))}`;
}
async function cacheStore(): Promise<Cache | null> {
  try {
    return typeof caches === 'undefined' ? null : await caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}
export async function getCachedTtsAudio(key: string): Promise<Blob | null> {
  try {
    const response = await (await cacheStore())?.match(key);
    if (response) return await response.blob();
  } catch {
    /* Storage can be denied in private browsing. */
  }
  return memory.get(key) ?? null;
}
export async function putCachedTtsAudio(key: string, blob: Blob): Promise<void> {
  try {
    const cache = await cacheStore();
    if (cache) {
      await cache.put(key, new Response(blob));
      return;
    }
  } catch {
    /* Keep playback usable when persistent storage is full. */
  }
  memory.set(key, blob);
}
export interface TtsAudioRequest {
  text: string;
  language: string;
  voiceGender: VoiceGender;
  signal?: AbortSignal;
}
export async function fetchOrSynthesizeTtsAudio({
  text,
  language,
  voiceGender,
  signal,
}: TtsAudioRequest): Promise<{ blob: Blob; cached: boolean }> {
  signal?.throwIfAborted();
  const user = getOfflineUser();
  const identity = getOfflineIdentityVersion();
  const check = () => {
    signal?.throwIfAborted();
    if (user !== getOfflineUser() || identity !== getOfflineIdentityVersion())
      throw new DOMException('Account changed', 'AbortError');
  };
  const key = ttsAudioKey(text, language, voiceGender);
  const hit = await getCachedTtsAudio(key);
  check();
  if (hit) return { blob: hit, cached: true };
  let response: Response;
  try {
    response = await apiFetch('/api/tts', {
      method: 'POST',
      silentPlanLimit: true,
      silentSubscriptionRequired: true,
      body: JSON.stringify({
        text: text.replace(/\s+/g, ' ').trim(),
        language,
        rate: 1.0,
        voiceGender,
      }),
      signal,
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new TtsFallbackError('offline');
  }
  signal?.throwIfAborted();
  const data = (await response.json().catch(() => ({}))) ?? {};
  if (data.noAudio) throw new TtsFallbackError('no_audio');
  if (response.status === 402 || (response.status === 429 && data.error === 'plan_limit'))
    throw new TtsFallbackError('quota');
  if (response.status === 502 && !data.fallback) throw new TtsFallbackError('offline');
  if (!response.ok || data.fallback || typeof data.audioContent !== 'string' || !data.audioContent)
    throw new TtsFallbackError('unavailable');
  let blob: Blob;
  try {
    const bytes = Uint8Array.from(atob(data.audioContent), (ch) => ch.charCodeAt(0));
    blob = new Blob([bytes], { type: data.contentType || 'audio/mpeg' });
  } catch {
    throw new TtsFallbackError('unavailable');
  }
  signal?.throwIfAborted();
  check();
  await putCachedTtsAudio(key, blob);
  if (identity !== getOfflineIdentityVersion()) {
    memory.delete(key);
    await (await cacheStore())?.delete(key);
  }
  check();
  return { blob, cached: false };
}

export interface BookAudioStatus {
  status: 'partial' | 'downloaded';
  done: number;
  total: number;
  voiceGender: VoiceGender;
}
type Manifest = BookAudioStatus & { keys: string[] };
let manifests: Record<string, Manifest> = {};
let manifestStorageFailed = false;
function readManifests(): Record<string, Manifest> {
  if (manifestStorageFailed) return manifests;
  try {
    const stored = localStorage.getItem(MANIFEST_KEY);
    if (!stored) return manifests;
    const value: unknown = JSON.parse(stored);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return manifests;
    return Object.fromEntries(
      Object.entries(value).filter(
        ([, entry]) =>
          entry &&
          Array.isArray(entry.keys) &&
          entry.keys.every((key: unknown) => typeof key === 'string'),
      ),
    );
  } catch {
    return manifests;
  }
}
function writeManifests(value: Record<string, Manifest>) {
  manifests = value;
  try {
    localStorage.setItem(MANIFEST_KEY, JSON.stringify(value));
  } catch {
    manifestStorageFailed = true;
  }
}
function bookKey(bookId: string, language: string) {
  return JSON.stringify([getOfflineUser(), language, bookId]);
}
export function getBookAudioStatus(bookId: string, language: string): BookAudioStatus | null {
  const entry = readManifests()[bookKey(bookId, language)];
  if (!entry) return null;
  const { status, done, total, voiceGender } = entry;
  return { status, done, total, voiceGender };
}
const downloads = new Map<string, { controller: AbortController; finished: Promise<void> }>();
export async function downloadBookAudio({
  bookId,
  language,
  lessons,
  voiceGender,
  onProgress,
  signal,
}: {
  bookId: string;
  language: string;
  lessons: { textContent: string }[];
  voiceGender: VoiceGender;
  onProgress?: (progress: { done: number; total: number }) => void;
  signal?: AbortSignal;
}): Promise<void> {
  if (!isValidLanguageCode(language)) throw new Error('Unsupported language');
  const pack = getLanguageConfig(language);
  const sentences = [
    ...new Set(lessons.flatMap((lesson) => extractListenSentences(lesson.textContent, pack))),
  ];
  if (!sentences.length) throw new TtsFallbackError('no_audio');
  const id = bookKey(bookId, language);
  if (downloads.has(id)) throw new Error('Book audio download already active');
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  downloads.set(id, { controller, finished });
  const user = getOfflineUser();
  const identity = getOfflineIdentityVersion();
  const check = () => {
    controller.signal.throwIfAborted();
    if (user !== getOfflineUser() || identity !== getOfflineIdentityVersion())
      throw new DOMException('Account changed', 'AbortError');
  };
  const keys = sentences.map((text) => ttsAudioKey(text, language, voiceGender));
  const previous = readManifests()[id];
  const owned = [...new Set([...(previous?.keys ?? []), ...keys])];
  const report = (done: number) => {
    check();
    writeManifests({
      ...readManifests(),
      [id]: {
        status: done === keys.length ? 'downloaded' : 'partial',
        done,
        total: keys.length,
        voiceGender,
        keys: owned,
      },
    });
    onProgress?.({ done, total: keys.length });
  };
  try {
    check();
    report(0);
    for (let i = 0; i < sentences.length; i++) {
      check();
      await fetchOrSynthesizeTtsAudio({
        text: sentences[i],
        language,
        voiceGender,
        signal: controller.signal,
      });
      check();
      report(i + 1);
    }
  } finally {
    signal?.removeEventListener('abort', abort);
    downloads.delete(id);
    finish();
  }
}
export async function clearBookAudio(bookId: string, language: string): Promise<void> {
  const id = bookKey(bookId, language);
  const active = downloads.get(id);
  active?.controller.abort();
  await active?.finished;
  const all = readManifests();
  const entry = all[id];
  delete all[id];
  writeManifests(all);
  const retained = new Set(Object.values(all).flatMap((value) => value.keys));
  const cache = await cacheStore();
  for (const key of entry?.keys ?? []) {
    if (retained.has(key)) continue;
    memory.delete(key);
    await cache?.delete(key);
  }
}

let statusPromise: Promise<boolean> | undefined;
export function serverTtsConfigured(): Promise<boolean> {
  return (statusPromise ??= apiFetch('/api/tts/status')
    .then(async (response) => response.ok && (await response.json()).configured === true)
    .catch(() => false));
}

let purgeGeneration = 0;
export async function purgeTtsAudio(keepUserId?: string): Promise<void> {
  const epoch = ++purgeGeneration;
  const identity = getOfflineIdentityVersion();
  const current = () => epoch === purgeGeneration && identity === getOfflineIdentityVersion();
  const pending = [...downloads.entries()].filter(([id]) => JSON.parse(id)[0] !== keepUserId);
  pending.forEach(([, task]) => task.controller.abort());
  await Promise.all(pending.map(([, task]) => task.finished));
  if (!current()) return;
  const all = readManifests();
  for (const id of Object.keys(all)) if (JSON.parse(id)[0] !== keepUserId) delete all[id];
  writeManifests(all);
  let cache: Cache | null = null;
  try {
    if (typeof caches !== 'undefined' && (await caches.keys()).includes(CACHE_NAME))
      cache = await caches.open(CACHE_NAME);
  } catch {
    /* Storage can be denied. */
  }
  if (!current()) return;
  const stored = await cache?.keys().catch(() => []);
  if (!current()) return;
  const keys = new Set([...memory.keys(), ...(stored ?? []).map((request) => request.url)]);
  for (const key of keys) {
    if (!current()) return;
    const owner = JSON.parse(decodeURIComponent(new URL(key).pathname.slice('/tts/'.length)))[0];
    if (owner === keepUserId) continue;
    memory.delete(key);
    await cache?.delete(key);
  }
  statusPromise = undefined;
}
