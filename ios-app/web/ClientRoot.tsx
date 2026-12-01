'use client';
import { Suspense, useEffect, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import dynamic from 'next/dynamic';
import NativeIntlProvider from './NativeIntlProvider';
import StartupSurface from './StartupSurface';
import Recovery from './Recovery';
import {
  isLocalNative,
  nativeGeneration,
  subscribeNativeAccount,
  nativeAccountSnapshot,
} from '@/lib/native-session';
import NativeLinkBridge from '@/components/NativeBridge/NativeLinkBridge';
import { hideSplash } from '@/lib/native-app';
const OnlineRoot = dynamic(() => import('./OnlineRoot'));
export default function ClientRoot({ children }: { children: ReactNode }) {
  return (
    <NativeIntlProvider>
      <NativeLinkBridge />
      <Suspense>
        <StartupGate>{children}</StartupGate>
      </Suspense>
    </NativeIntlProvider>
  );
}
function StartupGate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [online, setOnline] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const publicRoute =
    /^\/(welcome|login|register|reset-password|two-factor|recovery|starter|vocab-test)(\/|$)/.test(
      pathname,
    );
  useEffect(() => {
    if (
      window.__ENV__?.IOS_LOCAL_BUNDLE !== '1' ||
      !['https://readfox.app', 'https://test.readfox.app'].includes(window.__ENV__?.API_URL ?? '')
    ) {
      setInvalid(true);
      return;
    }
    if (!isLocalNative()) return;
    const epoch = nativeGeneration();
    let stopped = false;
    void window.Capacitor?.Plugins?.NativeCredentials?.identity?.()
      .then(async (receipt) => {
        if (
          stopped ||
          epoch !== nativeGeneration() ||
          !(receipt as { hasCredentials?: boolean } | null)?.hasCredentials
        )
          return;
        const { fetchBootstrap } = await import('@/lib/bootstrap');
        const result = await fetchBootstrap();
        if (
          !stopped &&
          epoch === nativeGeneration() &&
          result.ok &&
          result.data.user?.id &&
          !result.data.billing.suspended
        ) {
          setOnline(true);
          performance.mark('readfox-authenticated-data-ready');
          void window.Capacitor?.Plugins?.NativeCredentials?.verifyIdentity?.().catch(() => {});
        }
      })
      .catch(() => {});
    const unsubscribe = subscribeNativeAccount(() => {
      if (!nativeAccountSnapshot().data) setOnline(false);
    });
    return () => {
      stopped = true;
      unsubscribe();
    };
  }, []);
  useEffect(() => {
    let stopped = false;
    let signalled = false;
    let frame = 0;
    const ready = () => {
      if (
        signalled ||
        !document.querySelector(
          '[data-testid="native-welcome"], [data-startup-usable], [data-testid="native-account-entry"]',
        )
      )
        return;
      signalled = true;
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          if (stopped) return;
          performance.mark('readfox-startup-interactive');
          void Promise.resolve(window.Capacitor?.Plugins?.NativeCredentials?.ready?.())
            .catch(() => {})
            .then(() => {
              if (!stopped) void hideSplash();
            });
        });
      });
    };
    const observer = new MutationObserver(ready);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true });
    ready();
    return () => {
      stopped = true;
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  if (invalid || pathname.replace(/\/$/, '') === '/recovery') return <Recovery />;
  if (publicRoute) return <>{children}</>;
  return online ? <OnlineRoot>{children}</OnlineRoot> : <StartupSurface />;
}
