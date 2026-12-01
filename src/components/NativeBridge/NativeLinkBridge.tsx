'use client';
import { useEffect } from 'react';
import { listenForAppLinks, listenForNotificationTaps } from '@/lib/app-url';
import { hardNavigate } from '@/lib/app-routes';
import { rememberPendingShare } from '@/lib/share-import';
import { isLocalNative } from '@/lib/native-session';
export default function NativeLinkBridge() {
  useEffect(() => listenForNotificationTaps((path) => hardNavigate(path)), []);
  useEffect(
    () =>
      listenForAppLinks((path) => {
        if (path.startsWith('/share'))
          rememberPendingShare(new URL(path, 'https://readfox.app').searchParams.get('url'));
        if (
          isLocalNative() &&
          (/^\/api\/auth\//.test(path) || path.startsWith('/reset-password?'))
        ) {
          window.open('https://readfox.app' + path, '_blank', 'noopener,noreferrer');
          return;
        }
        hardNavigate(path);
      }),
    [],
  );
  return null;
}
