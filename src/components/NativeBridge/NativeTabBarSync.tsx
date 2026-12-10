'use client';

import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { useAppPathname as usePathname, useAppRouter as useRouter } from '@/lib/app-navigation';
import { useTranslations } from 'next-intl';
import { isBareRoute } from '@/lib/auth-client';
import {
  configureNativeTabBar,
  hasNativeTabBar,
  onNativeTabSelected,
  onNativeTabReselected,
  setNativeTabBadge,
  setNativeTabBarVisible,
} from '@/lib/native-app';
import { coversTabBar, hasOwnHeader, ME_TAB, nativeTabs, selectedNativeTab } from './tab-bar';
import { useTabPreference } from './use-tab-preference';
import { useRegularNativeWindow } from './ipad-layout';
import { scheduleIdle } from '@/lib/offline/idle';
import { useReviewReady } from '@/components/NavHeader/useReviewReady';

/** Drives the shell's UITabBar from the web routes. Mounted only inside the app. */
export default function NativeTabBarSync() {
  const pathname = usePathname();
  const router = useRouter();
  const tNav = useTranslations('nav');
  const [ready] = useState(hasNativeTabBar);
  const [covered, setCovered] = useState(false);
  const regularWindow = useRegularNativeWindow();
  const [extra] = useTabPreference();
  const tabs = useMemo(
    () =>
      nativeTabs(extra).map(({ href, labelKey, icon }) => ({
        id: href,
        title: tNav(labelKey),
        icon,
      })),
    [extra, tNav],
  );
  useEffect(
    () =>
      scheduleIdle(() => {
        for (const tab of tabs) router.prefetch(tab.id);
      }),
    [router, tabs],
  );
  const selected = selectedNativeTab(pathname, extra);
  const dueCount = useReviewReady();
  const openTab = useEffectEvent((id: string) => {
    if (id !== pathname && tabs.some((tab) => tab.id === id)) {
      router.replace(id, { scroll: id === ME_TAB.href });
    }
  });
  const reselectTab = useEffectEvent((id: string) => {
    if (id !== selected || !tabs.some((tab) => tab.id === id)) return;
    window.scrollTo({
      top: 0,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
  });

  useEffect(() => {
    if (!ready) return;
    document.documentElement.dataset.nativeTabbar = '';
    const stopSelected = onNativeTabSelected((id) => openTab(id));
    const stopReselected = onNativeTabReselected((id) => reselectTab(id));
    return () => {
      stopSelected();
      stopReselected();
    };
  }, [ready]);

  useEffect(() => {
    if (!ready) return;
    void configureNativeTabBar(tabs, selected);
  }, [ready, tabs, selected]);

  useEffect(() => {
    if (!ready) return;
    const target = tabs.some((tab) => tab.id === '/practice') ? '/practice' : ME_TAB.href;
    for (const tab of tabs) void setNativeTabBadge(tab.id, tab.id === target ? dueCount : 0);
  }, [ready, selected, tabs, dueCount]);

  useEffect(() => {
    if (!ready) return;
    let frame = 0;
    const check = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setCovered(coversTabBar(document)));
    };
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-hidden', 'role', 'hidden', 'data-open'],
    });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [ready]);

  const tabsAvailable = !isBareRoute(pathname) && !hasOwnHeader(pathname) && !covered;
  const visible = !regularWindow && tabsAvailable;
  useEffect(() => {
    if (!ready) return;
    void setNativeTabBarVisible(visible);
    document.documentElement.toggleAttribute('data-native-tabbar-hidden', !visible);
  }, [ready, visible]);

  return null;
}
