'use client';
import NextLink from 'next/link';
import {
  usePathname as useNextPathname,
  useRouter as useNextRouter,
  useSearchParams,
} from 'next/navigation';
import { useMemo, type ComponentProps } from 'react';
import { appHref, canonicalAppPath, hardNavigate } from './app-routes';
import { isLocalNative } from './native-session';
export { appHref, hardNavigate, canonicalAppPath } from './app-routes';
export function AppLink({ href, ...props }: ComponentProps<typeof NextLink>) {
  const value =
    typeof href === 'string'
      ? href
      : `${href.pathname ?? ''}${href.query ? '?' + new URLSearchParams(href.query as Record<string, string>).toString() : ''}${href.hash ?? ''}`;
  const target = appHref(value);
  if (isLocalNative() && /^https:/.test(target))
    return <a {...props} href={target} target="_blank" rel="noopener noreferrer" />;
  return <NextLink {...props} href={isLocalNative() ? target : href} />;
}
export function useAppRouter() {
  const router = useNextRouter();
  return useMemo(
    () => ({
      ...router,
      push: (href: string, options?: Parameters<typeof router.push>[1]) => {
        const target = appHref(href);
        if (isLocalNative() && /^https:/.test(target)) hardNavigate(href);
        else router.push(target, options);
      },
      replace: (href: string, options?: Parameters<typeof router.replace>[1]) => {
        const target = appHref(href);
        if (isLocalNative() && /^https:/.test(target)) hardNavigate(href);
        else router.replace(target, options);
      },
      prefetch: (href: string, options?: Parameters<typeof router.prefetch>[1]) => {
        const target = appHref(href);
        if (!isLocalNative() || !/^https:/.test(target)) router.prefetch(target, options);
      },
    }),
    [router],
  );
}
export function useAppPathname() {
  const pathname = useNextPathname();
  const search = useSearchParams();
  return isLocalNative() ? canonicalAppPath(pathname, search.toString()) : pathname;
}
