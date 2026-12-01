import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from '@/lib/api-base';
import { setOfflineUser } from './identity';
import {
  clearBookAudio,
  downloadBookAudio,
  fetchOrSynthesizeTtsAudio,
  getBookAudioStatus,
  getCachedTtsAudio,
  putCachedTtsAudio,
  purgeTtsAudio,
  TtsFallbackError,
  ttsAudioKey,
} from './tts-audio';
vi.mock('@/lib/api-base', () => ({ apiFetch: vi.fn() }));
const fetchMock = vi.mocked(apiFetch);
let sequence = 0;
let bookId: string;
beforeEach(() => {
  bookId = `book-${++sequence}`;
  setOfflineUser(bookId);
  vi.stubGlobal('localStorage', undefined);
  fetchMock
    .mockReset()
    .mockImplementation(async () =>
      Response.json({ audioContent: btoa('MP3'), contentType: 'audio/mpeg' }),
    );
});
afterEach(() => vi.unstubAllGlobals());
const request = { text: 'Hello world.', language: 'en', voiceGender: 'female' as const };
describe('sentence audio cache', () => {
  it('normalizes text and isolates language, gender and account', () => {
    expect(ttsAudioKey(' Hello  world. ', 'en', 'female')).toBe(
      ttsAudioKey('Hello world.', 'en', 'female'),
    );
    expect(ttsAudioKey(request.text, 'en', 'female')).not.toBe(
      ttsAudioKey(request.text, 'en', 'male'),
    );
    expect(ttsAudioKey(request.text, 'en', 'female')).not.toBe(
      ttsAudioKey(request.text, 'fr', 'female'),
    );
    const before = ttsAudioKey(request.text, 'en', 'female');
    setOfflineUser('other');
    expect(ttsAudioKey(request.text, 'en', 'female')).not.toBe(before);
  });
  it('synthesizes once at 1x and replays cached audio offline', async () => {
    const first = await fetchOrSynthesizeTtsAudio(request);
    expect(first.cached).toBe(false);
    expect(await first.blob.text()).toBe('MP3');
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ ...request, rate: 1 });
    fetchMock.mockRejectedValue(new TypeError('offline'));
    expect((await fetchOrSynthesizeTtsAudio(request)).cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('uses CacheStorage across writes without retaining an extra memory copy', async () => {
    const stored = new Map<string, Response>();
    const cache = {
      match: vi.fn(async (key: string) => stored.get(key)?.clone()),
      put: vi.fn(async (key: string, value: Response) => {
        stored.set(key, value);
      }),
    };
    vi.stubGlobal('caches', { open: vi.fn().mockResolvedValue(cache) });
    const key = ttsAudioKey('persistent', 'en', 'female');
    await putCachedTtsAudio(key, new Blob(['saved']));
    expect(await (await getCachedTtsAudio(key))?.text()).toBe('saved');
    expect(cache.match).toHaveBeenCalledWith(key);
  });
  it('handles denied CacheStorage with a session cache', async () => {
    vi.stubGlobal('caches', { open: vi.fn().mockRejectedValue(new Error('Denied')) });
    const key = ttsAudioKey('private', 'en', 'female');
    await putCachedTtsAudio(key, new Blob(['private']));
    expect(await (await getCachedTtsAudio(key))?.text()).toBe('private');
  });
  it.each([
    [402, { planLimit: true }, 'quota'],
    [429, { error: 'plan_limit' }, 'quota'],
    [503, { fallback: true }, 'unavailable'],
    [404, { noAudio: true }, 'no_audio'],
    [502, { error: 'Unavailable' }, 'offline'],
  ])('types response %s as %s', async (status, data, reason) => {
    fetchMock.mockResolvedValue(Response.json(data, { status: Number(status) }));
    await expect(fetchOrSynthesizeTtsAudio(request)).rejects.toMatchObject({
      name: 'TtsFallbackError',
      reason,
    });
  });
  it('types network failures and preserves aborts', async () => {
    fetchMock.mockRejectedValue(new TypeError('offline'));
    await expect(fetchOrSynthesizeTtsAudio(request)).rejects.toEqual(
      new TtsFallbackError('offline'),
    );
    const controller = new AbortController();
    controller.abort();
    await expect(
      fetchOrSynthesizeTtsAudio({ ...request, signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('rejects invalid audio without caching it', async () => {
    fetchMock.mockResolvedValue(Response.json({ audioContent: '!!invalid' }));
    await expect(fetchOrSynthesizeTtsAudio(request)).rejects.toMatchObject({
      reason: 'unavailable',
    });
    expect(await getCachedTtsAudio(ttsAudioKey(request.text, 'en', 'female'))).toBeNull();
  });
});
describe('book audio downloads', () => {
  const lessons = [{ textContent: 'Hello world. Another sentence.' }];
  it('reports progress, skips cached sentences, records and clears its manifest', async () => {
    const onProgress = vi.fn();
    const options = { bookId, language: 'en', lessons, voiceGender: 'female' as const, onProgress };
    await downloadBookAudio(options);
    expect(onProgress.mock.calls.map(([progress]) => progress)).toEqual([
      { done: 0, total: 2 },
      { done: 1, total: 2 },
      { done: 2, total: 2 },
    ]);
    expect(getBookAudioStatus(bookId, 'en')).toEqual({
      status: 'downloaded',
      done: 2,
      total: 2,
      voiceGender: 'female',
    });
    await downloadBookAudio(options);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await clearBookAudio(bookId, 'en');
    expect(getBookAudioStatus(bookId, 'en')).toBeNull();
    expect(await getCachedTtsAudio(ttsAudioKey('Hello world.', 'en', 'female'))).toBeNull();
  });
  it('retains partial progress and can retry a quota failure', async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ audioContent: btoa('one') }))
      .mockResolvedValueOnce(Response.json({ planLimit: true }, { status: 402 }));
    const options = { bookId, language: 'en', lessons, voiceGender: 'male' as const };
    await expect(downloadBookAudio(options)).rejects.toMatchObject({ reason: 'quota' });
    expect(getBookAudioStatus(bookId, 'en')).toMatchObject({ status: 'partial', done: 1 });
    fetchMock.mockResolvedValue(Response.json({ audioContent: btoa('two') }));
    await downloadBookAudio(options);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
  it('clearing one book keeps audio referenced by another book', async () => {
    await downloadBookAudio({ bookId, language: 'en', lessons, voiceGender: 'female' });
    await downloadBookAudio({
      bookId: `${bookId}-other`,
      language: 'en',
      lessons,
      voiceGender: 'female',
    });
    await clearBookAudio(bookId, 'en');
    expect(await getCachedTtsAudio(ttsAudioKey('Hello world.', 'en', 'female'))).not.toBeNull();
  });
});

it('fences a response after sign-out and return to the same account', async () => {
  let resolve!: (value: Response) => void;
  fetchMock.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const key = ttsAudioKey(request.text, 'en', 'female');
  const pending = fetchOrSynthesizeTtsAudio(request);
  const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
  setOfflineUser(null);
  setOfflineUser(bookId);
  resolve(Response.json({ audioContent: btoa('stale') }));
  await rejected;
  expect(await getCachedTtsAudio(key)).toBeNull();
});
it('clear waits for an active download and cannot leave late audio behind', async () => {
  let resolve!: (value: Response) => void;
  fetchMock.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const pending = downloadBookAudio({
    bookId,
    language: 'en',
    lessons: [{ textContent: 'Pending sentence.' }],
    voiceGender: 'female',
  });
  const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
  const clearing = clearBookAudio(bookId, 'en');
  resolve(Response.json({ audioContent: btoa('late') }));
  await rejected;
  await clearing;
  expect(getBookAudioStatus(bookId, 'en')).toBeNull();
  expect(await getCachedTtsAudio(ttsAudioKey('Pending sentence.', 'en', 'female'))).toBeNull();
});
it('purges sentence audio and manifests on sign-out', async () => {
  await downloadBookAudio({
    bookId,
    language: 'en',
    lessons: [{ textContent: 'Private sentence.' }],
    voiceGender: 'male',
  });
  const key = ttsAudioKey('Private sentence.', 'en', 'male');
  await purgeTtsAudio();
  expect(await getCachedTtsAudio(key)).toBeNull();
  expect(getBookAudioStatus(bookId, 'en')).toBeNull();
});
it('does not mark an empty book as downloaded', async () => {
  await expect(
    downloadBookAudio({
      bookId,
      language: 'en',
      lessons: [{ textContent: '' }],
      voiceGender: 'female',
    }),
  ).rejects.toMatchObject({ reason: 'no_audio' });
  expect(getBookAudioStatus(bookId, 'en')).toBeNull();
});
