'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { getActiveLanguage } from '@/lib/data-layer';
import { getOfflineIdentityVersion, getOfflineUser } from './identity';
import {
  getBookDownloadState,
  hydrateBookDownload,
  IDLE_DOWNLOAD,
  subscribeBookDownloads,
  type DownloadTarget,
} from './download-queue';

export function useBookDownload(
  collection: DownloadTarget,
  { hydrate = false }: { hydrate?: boolean } = {},
) {
  const version = useSyncExternalStore(subscribeBookDownloads, getOfflineIdentityVersion, () => 0);
  const language = collection.language ?? getActiveLanguage();
  const state = useSyncExternalStore(
    subscribeBookDownloads,
    () => getBookDownloadState(getOfflineUser(), language, collection.id),
    () => IDLE_DOWNLOAD,
  );
  const userId = getOfflineUser();
  useEffect(() => {
    if (hydrate && userId) void hydrateBookDownload(userId, language, collection.id);
  }, [hydrate, userId, language, collection.id, version]);
  return { state, userId, language };
}
