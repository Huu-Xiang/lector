'use client';

import type { ComponentProps } from 'react';
import { AppLink as Link } from '@/lib/app-navigation';
import { useAppPathname as usePathname } from '@/lib/app-navigation';
import { localizePublicPath, publicLocalePrefixFromPath } from '@/lib/public-locale';

export function ClientPublicLink({
  href,
  localePrefix,
  ...rest
}: ComponentProps<typeof Link> & { localePrefix?: string }) {
  const pathname = usePathname();
  const prefix = localePrefix ?? publicLocalePrefixFromPath(pathname);
  const localized = typeof href === 'string' ? localizePublicPath(href, prefix) : href;
  return <Link href={localized} {...rest} />;
}
