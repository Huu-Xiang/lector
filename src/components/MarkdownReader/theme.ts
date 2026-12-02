import { WordState } from '@/types';

export const WORD_HIGHLIGHT_MODES = ['saved', 'smart', 'clean'] as const;
export type WordHighlightMode = (typeof WORD_HIGHLIGHT_MODES)[number];

export function isWordHighlightMode(value: unknown): value is WordHighlightMode {
  return typeof value === 'string' && (WORD_HIGHLIGHT_MODES as readonly string[]).includes(value);
}

// Calm gapped whisper-bar underlines (Scheme B): draws a soft, inset rounded
// ochre underline that keeps a visual gap between adjacent saved words and
// fades out as familiarity grows, disappearing by level4.
export const stateClasses: Record<WordState, string> = {
  new: '',
  level1: 'reader-saved-l1',
  level2: 'reader-saved-l2',
  level3: 'reader-saved-l3',
  level4: '',
  known: '',
  ignored: '',
};

/** Subtle slate dotted cue for words predicted above the learner's reading level in Smart mode. */
export const SMART_HINT_CLASS = 'reader-smart-hint';

export function wordCellHighlightClass({
  state,
  mode = 'saved',
  isSmartHint = false,
}: {
  state?: WordState;
  mode?: WordHighlightMode;
  isSmartHint?: boolean;
}): string {
  if (mode === 'clean') return '';
  const resolvedState: WordState = state ?? 'new';
  if (mode === 'smart') {
    if (resolvedState === 'known' || resolvedState === 'ignored' || resolvedState === 'level4') {
      return '';
    }
    if (resolvedState === 'level1' || resolvedState === 'level2' || resolvedState === 'level3') {
      return stateClasses[resolvedState];
    }
    return isSmartHint ? SMART_HINT_CLASS : '';
  }
  return stateClasses[resolvedState];
}
