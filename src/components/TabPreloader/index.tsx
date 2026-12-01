'use client';

import { useEffect } from 'react';
import { useAppPathname as usePathname, useAppRouter as useRouter } from '@/lib/app-navigation';
import { activeTenantId } from '@/lib/language-cache';
import { markVisited, preloadTabs } from '@/lib/tab-preload';
import LibraryWarmer from './LibraryWarmer';

const FALLBACK_DELAY_MS = 1500;

export default function TabPreloader() {
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    markVisited(pathname);
    const userId = activeTenantId();
    if (!userId) return;
    const run = () => void preloadTabs(userId, pathname, (href) => router.prefetch(href));
    if (typeof requestIdleCallback === 'function') {
      const id = requestIdleCallback(run);
      return () => cancelIdleCallback(id);
    }
    const id = setTimeout(run, FALLBACK_DELAY_MS);
    return () => clearTimeout(id);
  }, [pathname, router]);

  return <LibraryWarmer />;
}
