'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { apiFetch } from '@/lib/api-base';
import { isLocalNative } from '@/lib/native-session';
import { imageBlob, privateAssetPath } from '@/lib/native-assets';
import { assetUrl } from '@/lib/asset-url';
import { getOfflineIdentityVersion, getOfflineUser, OFFLINE_IDENTITY_EVENT } from './identity';
import { resolveDownloadedAsset } from './books';
import { readCachedCover } from './covers';

function subscribe(onChange: () => void) {
  window.addEventListener(OFFLINE_IDENTITY_EVENT, onChange);
  return () => window.removeEventListener(OFFLINE_IDENTITY_EVENT, onChange);
}

export function useOfflineAsset(source?: string): string | undefined {
  const version = useSyncExternalStore(subscribe, getOfflineIdentityVersion, () => 0);
  const userId = getOfflineUser();
  const [cached, setCached] = useState<{ source: string; version: number; url: string } | null>(
    null,
  );
  useEffect(() => {
    if (!source || !userId) return;
    const controller = new AbortController();
    const privatePath =
      isLocalNative() || source.includes('/api/import/photo-assets/')
        ? privateAssetPath(source)
        : null;
    let canceled = false;
    let objectUrl: string | undefined;
    void (
      source.startsWith('/library-covers/')
        ? readCachedCover(source).then((cover) => cover ?? resolveDownloadedAsset(userId, source))
        : resolveDownloadedAsset(userId, source)
    )
      .then(async (blob) => {
        if (blob && isLocalNative())
          return imageBlob(new Response(blob, { headers: { 'Content-Type': blob.type } }));
        return (
          blob ??
          (privatePath
            ? imageBlob(await apiFetch(privatePath, { signal: controller.signal }))
            : null)
        );
      })
      .then((blob) => {
        if (canceled || !blob || typeof URL.createObjectURL !== 'function') return;
        objectUrl = URL.createObjectURL(blob);
        setCached({ source, version, url: objectUrl });
      })
      .catch(() => {});
    return () => {
      canceled = true;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [source, userId, version]);
  return cached && cached.source === source && cached.version === version
    ? cached.url
    : source && !(isLocalNative() && privateAssetPath(source))
      ? assetUrl(source)
      : undefined;
}
