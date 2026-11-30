'use client';

import type { ComponentProps } from 'react';
import { useOfflineAsset } from '@/lib/offline/use-asset';

export default function OfflineImage({
  src,
  alt,
  ...props
}: Omit<ComponentProps<'img'>, 'src'> & { src: string; alt: string }) {
  const source = useOfflineAsset(src);
  return (
    <img
      src={source}
      alt={alt}
      loading="lazy"
      className="my-3 h-auto max-w-full rounded-lg"
      {...props}
    />
  );
}
