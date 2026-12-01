'use client';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
  type SyntheticEvent,
} from 'react';
import { apiFetch, apiUrl } from './api-base';
import { isLocalNative } from './native-session';
import { getOfflineIdentityVersion, subscribeOfflineIdentity } from './offline/identity';

export function useNativeMediaSource(
  source: string | undefined,
  audio: RefObject<HTMLAudioElement | null>,
) {
  const local = isLocalNative();
  const version = useSyncExternalStore(
    subscribeOfflineIdentity,
    getOfflineIdentityVersion,
    () => 0,
  );
  const [ticket, setTicket] = useState<{ source: string; url: string; version: number } | null>(
    null,
  );
  const resume = useRef<{ time: number; playing: boolean } | null>(null);
  const expires = useRef(0);
  const renew = useCallback(
    async (signal?: AbortSignal) => {
      if (!local || !source) return;
      const parsed = new URL(source);
      const match = /^\/api\/lessons\/([^/]+)\/audio$/.exec(parsed.pathname);
      if (parsed.origin !== new URL(apiUrl('/api/')).origin || !match)
        throw new Error('Invalid audio source');
      const response = await apiFetch('/api/native-media/ticket', {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lessonId: decodeURIComponent(match[1]),
          language: parsed.searchParams.get('language'),
        }),
      });
      if (!response.ok) throw new Error('Audio unavailable');
      const value = (await response.json()) as { path: string; expiresAt: number };
      if (
        !/^\/api\/native-media\/audio\?ticket=[a-zA-Z0-9_.-]+$/.test(value.path) ||
        !Number.isFinite(value.expiresAt)
      )
        throw new Error('Invalid audio capability');
      if (signal?.aborted || version !== getOfflineIdentityVersion()) return;
      expires.current = value.expiresAt;
      setTicket({ source, url: apiUrl(value.path), version });
    },
    [local, source, version],
  );
  useEffect(() => {
    if (!local || !source) return;
    const controller = new AbortController();
    const element = audio.current;
    void Promise.resolve()
      .then(() => renew(controller.signal))
      .catch(() => {});
    return () => {
      controller.abort();
      element?.pause();
    };
  }, [local, source, renew, audio]);
  const onError = async () => {
    if (!local || Date.now() < expires.current - 1000) return false;
    if (audio.current)
      resume.current = { time: audio.current.currentTime, playing: !audio.current.paused };
    try {
      await renew();
      return true;
    } catch {
      return false;
    }
  };
  const onLoadedMetadata = (event: SyntheticEvent<HTMLAudioElement>) => {
    if (!resume.current) return;
    const value = resume.current;
    resume.current = null;
    const element = event.currentTarget;
    element.currentTime = value.time;
    if (value.playing) void element.play().catch(() => {});
  };
  return {
    src: local
      ? ticket && ticket.source === source && ticket.version === version
        ? ticket.url
        : undefined
      : source,
    onError,
    onLoadedMetadata,
  };
}
