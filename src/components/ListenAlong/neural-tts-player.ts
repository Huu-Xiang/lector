import {
  fetchOrSynthesizeTtsAudio,
  TtsFallbackError,
  type TtsFallbackReason,
  type VoiceGender,
} from '@/lib/offline/tts-audio';
import type {
  BrowserTtsPlayer,
  BrowserTtsCallbacks,
  PlaySentenceOptions,
} from './browser-tts-player';

export function createNeuralTtsPlayer({
  language,
  voiceGender,
  fallback,
  getSentenceAt,
  onFallback,
}: {
  language: string;
  voiceGender: VoiceGender;
  fallback: BrowserTtsPlayer;
  getSentenceAt?: (index: number) => string | undefined;
  onFallback?: (reason: TtsFallbackReason) => void;
}): BrowserTtsPlayer {
  const audio = new Audio();
  audio.preservesPitch = true;
  let generation = 0;
  let disposed = false;
  let url: string | null = null;
  let controller: AbortController | null = null;
  const pending = new Map<number, Promise<{ blob: Blob; cached: boolean }>>();
  const release = () => {
    audio.onended = audio.onerror = audio.onplaying = null;
    audio.pause();
    audio.removeAttribute('src');
    if (url) URL.revokeObjectURL(url);
    url = null;
  };
  const stop = () => {
    generation++;
    controller?.abort();
    controller = null;
    pending.clear();
    release();
    fallback.stop();
  };
  return {
    playSentence(
      index: number,
      text: string,
      rate: number,
      callbacks?: BrowserTtsCallbacks,
      options?: PlaySentenceOptions,
    ) {
      if (disposed) return;
      if (options?.cancelBeforeSpeak !== false) stop();
      generation++;
      const current = generation;
      release();
      controller ??= new AbortController();
      const signal = controller.signal;
      const load = (i: number, sentence: string) => {
        let task = pending.get(i);
        if (!task) {
          const prefetch: string[] = [];
          for (let next = i + 1; next <= i + 5; next++) {
            const upcoming = getSentenceAt?.(next);
            if (!upcoming) break;
            prefetch.push(upcoming);
          }
          task = fetchOrSynthesizeTtsAudio({
            text: sentence,
            language,
            voiceGender,
            signal,
            prefetch,
          });
          pending.set(i, task);
          void task.catch(() => {
            if (pending.get(i) === task) pending.delete(i);
          });
        }
        return task;
      };
      for (const i of pending.keys()) if (i < index || i > index + 2) pending.delete(i);
      const request = load(index, text);
      for (const next of [index + 1, index + 2]) {
        const sentence = getSentenceAt?.(next);
        if (sentence) void load(next, sentence).catch(() => {});
      }
      const live = () => !disposed && generation === current;
      let settled = false;
      const fail = (error: unknown) => {
        if (!live() || settled) return;
        settled = true;
        release();
        if (error instanceof TtsFallbackError && error.reason !== 'no_audio') {
          onFallback?.(error.reason);
          fallback.playSentence(
            index,
            text,
            rate,
            {
              onStart: () => {
                if (live()) callbacks?.onStart?.();
              },
              onEnd: () => {
                if (live()) callbacks?.onEnd?.();
              },
              onInterrupted: () => {
                if (live()) callbacks?.onInterrupted?.();
              },
              onError: (code, detail) => {
                if (live()) callbacks?.onError?.(code, detail);
              },
            },
            options,
          );
        } else callbacks?.onError?.('speech_error');
      };
      void request
        .then(async ({ blob }) => {
          if (!live()) return;
          url = URL.createObjectURL(blob);
          audio.src = url;
          audio.playbackRate = rate;
          audio.onplaying = () => {
            if (live() && !settled) callbacks?.onStart?.();
          };
          audio.onended = () => {
            if (!live() || settled) return;
            settled = true;
            pending.delete(index);
            release();
            callbacks?.onEnd?.();
          };
          audio.onerror = () => fail(new TtsFallbackError('unavailable'));
          await audio.play();
        })
        .catch(fail);
    },
    stop,
    dispose() {
      disposed = true;
      stop();
      fallback.dispose();
    },
  };
}
