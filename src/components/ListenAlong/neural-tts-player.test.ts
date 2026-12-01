import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fetchOrSynthesizeTtsAudio, TtsFallbackError } from '@/lib/offline/tts-audio';
import { createNeuralTtsPlayer } from './neural-tts-player';
vi.mock('@/lib/offline/tts-audio', async (original) => ({
  ...(await original<typeof import('@/lib/offline/tts-audio')>()),
  fetchOrSynthesizeTtsAudio: vi.fn(),
}));
const synthesize = vi.mocked(fetchOrSynthesizeTtsAudio);
const fallback = { playSentence: vi.fn(), stop: vi.fn(), dispose: vi.fn() };
let audio: {
  src: string;
  playbackRate: number;
  onended: (() => void) | null;
  onplaying: (() => void) | null;
  onerror: (() => void) | null;
  play: ReturnType<typeof vi.fn>;
  pause: ReturnType<typeof vi.fn>;
  removeAttribute: ReturnType<typeof vi.fn>;
};
const flush = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};
beforeEach(() => {
  vi.clearAllMocks();
  synthesize.mockReset().mockResolvedValue({ blob: new Blob(['mp3']), cached: false });
  audio = {
    src: '',
    playbackRate: 1,
    onended: null,
    onplaying: null,
    onerror: null,
    play: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn(),
    removeAttribute: vi.fn(),
  };
  vi.stubGlobal(
    'Audio',
    class {
      constructor() {
        return audio;
      }
    },
  );
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mp3');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const create = (extra = {}) =>
  createNeuralTtsPlayer({ language: 'en', voiceGender: 'female', fallback, ...extra });
it('plays MP3 at local rate, fires lifecycle callbacks and revokes URLs', async () => {
  const player = create();
  const callbacks = { onStart: vi.fn(), onEnd: vi.fn() };
  player.playSentence(0, 'Hello.', 1.5, callbacks);
  await flush();
  expect(audio.src).toBe('blob:mp3');
  expect(audio.playbackRate).toBe(1.5);
  expect(audio.play).toHaveBeenCalledOnce();
  audio.onplaying?.();
  expect(callbacks.onStart).toHaveBeenCalledOnce();
  audio.onended?.();
  expect(callbacks.onEnd).toHaveBeenCalledOnce();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mp3');
  player.dispose();
  expect(fallback.dispose).toHaveBeenCalledOnce();
});
it('prefetches exactly two next sentences and reuses their pending requests on advance', async () => {
  const sentences = ['One.', 'Two.', 'Three.', 'Four.'];
  const player = create({ getSentenceAt: (i: number) => sentences[i] });
  player.playSentence(0, sentences[0], 1);
  await flush();
  expect(synthesize.mock.calls.map(([request]) => request.text)).toEqual(sentences.slice(0, 3));
  audio.onended?.();
  player.playSentence(1, sentences[1], 0.8, undefined, { cancelBeforeSpeak: false });
  await flush();
  expect(synthesize.mock.calls.map(([request]) => request.text)).toEqual(sentences);
  player.dispose();
});
it('stops pending requests and prevents stale audio after a skip', async () => {
  let resolve!: (value: { blob: Blob; cached: boolean }) => void;
  synthesize.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const player = create();
  player.playSentence(0, 'Old.', 1);
  const signal = synthesize.mock.calls[0][0].signal;
  player.playSentence(1, 'New.', 1);
  await flush();
  expect(signal?.aborted).toBe(true);
  resolve({ blob: new Blob(['old']), cached: false });
  await flush();
  expect(audio.play).toHaveBeenCalledOnce();
  player.dispose();
});
it.each(['quota', 'unavailable', 'offline'] as const)(
  'falls back for %s and reports it',
  async (reason) => {
    synthesize.mockRejectedValue(new TtsFallbackError(reason));
    const onFallback = vi.fn();
    const player = create({ onFallback });
    player.playSentence(1, 'Hello.', 0.8);
    await flush();
    expect(onFallback).toHaveBeenCalledWith(reason);
    expect(fallback.playSentence).toHaveBeenCalledWith(
      1,
      'Hello.',
      0.8,
      expect.any(Object),
      undefined,
    );
    expect(audio.play).not.toHaveBeenCalled();
    player.dispose();
  },
);
it('respects no_audio without browser fallback', async () => {
  synthesize.mockRejectedValue(new TtsFallbackError('no_audio'));
  const player = create();
  const onError = vi.fn();
  player.playSentence(0, 'No voice.', 1, { onError });
  await flush();
  expect(onError).toHaveBeenCalledWith('speech_error');
  expect(fallback.playSentence).not.toHaveBeenCalled();
  player.dispose();
});
it('falls back once on media errors and ignores stale callbacks after stop', async () => {
  const player = create();
  const onEnd = vi.fn();
  player.playSentence(0, 'Hello.', 1, { onEnd });
  await flush();
  audio.onerror?.();
  expect(fallback.playSentence).toHaveBeenCalledOnce();
  const callbacks = fallback.playSentence.mock.calls[0][3];
  player.stop();
  callbacks.onEnd();
  expect(onEnd).not.toHaveBeenCalled();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mp3');
  player.dispose();
});
it('dispose prevents pending playback and new work', async () => {
  const player = create();
  player.playSentence(0, 'Hello.', 1);
  player.dispose();
  await flush();
  player.playSentence(1, 'Again.', 1);
  expect(audio.play).not.toHaveBeenCalled();
  expect(synthesize).toHaveBeenCalledTimes(1);
});
it('revokes each active object URL on replacement, stop and dispose', async () => {
  const player = create();
  player.playSentence(0, 'First.', 1);
  await flush();
  player.playSentence(1, 'Second.', 1);
  await flush();
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
  player.stop();
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
  player.playSentence(2, 'Third.', 1);
  await flush();
  player.dispose();
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(3);
});
it('reports playback permission rejection and releases the object URL', async () => {
  audio.play.mockRejectedValue(new DOMException('Gesture required', 'NotAllowedError'));
  const player = create();
  const onError = vi.fn();
  player.playSentence(0, 'Hello.', 1, { onError });
  await flush();
  expect(onError).toHaveBeenCalledWith('speech_error');
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mp3');
  expect(fallback.playSentence).not.toHaveBeenCalled();
  player.dispose();
});
