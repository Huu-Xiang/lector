'use client';

import { useTranslations } from 'next-intl';
import type { AnnotationColor, ReaderAnnotation } from '@/lib/annotations';

/** Resolves the highlight color for a word index inside a block, if any personal annotation covers it. */
export function annotationColorForWord(
  annotations: readonly ReaderAnnotation[] | undefined,
  wordIndex: number,
): AnnotationColor | null {
  if (!annotations || annotations.length === 0) return null;
  const match = annotations.find((item) => wordIndex >= item.startWord && wordIndex <= item.endWord);
  return match ? match.color : null;
}

/** Subtle trailing pill showing the count of public discussion notes on a paragraph. */
export function CommunityNotePill({
  blockIndex,
  count,
  onOpen,
}: {
  blockIndex: number;
  count: number;
  onOpen: (blockIndex: number) => void;
}) {
  const t = useTranslations('reader.annotations');
  if (count <= 0) return null;
  return (
    <button
      type="button"
      data-leaf=""
      data-testid={`community-note-pill-${blockIndex}`}
      aria-label={t('communityPillLabel', { count })}
      title={t('communityPillLabel', { count })}
      onClick={(event) => {
        event.stopPropagation();
        onOpen(blockIndex);
      }}
      className="ml-2 inline-flex items-center gap-1 rounded-full border border-border/70 bg-muted/70 px-2 py-0.5 align-middle font-sans text-[11px] leading-none font-medium text-muted-foreground transition-colors select-none hover:bg-accent hover:text-foreground print:hidden"
    >
      <span aria-hidden="true">💬</span>
      <span>{count}</span>
    </button>
  );
}
