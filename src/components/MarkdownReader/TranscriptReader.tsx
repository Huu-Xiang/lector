'use client';

import { memo } from 'react';
import { useTranslations } from 'next-intl';
import { Play } from 'lucide-react';
import type { ReaderAnnotation } from '@/lib/annotations';
import type { LanguageConfig, WordSegmentation } from '@/lib/languages';
import { foldWord, lookupByVocabKeys } from '@/lib/languages';
import type { TranscriptSegment, WordState } from '@/types';
import type { AnnotationSelection, WordSource } from './types';
import type { ActiveReaderWord } from './ReaderArticle';
import { annotationColorForWord, CommunityNotePill } from './CommunityNotePill';
import {
  computePhraseHighlightSetForBlock,
  phraseHighlightTouchesBlock,
  splitWords,
  type HighlightedPhrase,
} from './utils';
import { wordReading, type AnnotationMode } from './annotation';
import type { WordHighlightMode } from './theme';
import { readerWrapClass } from './wrap';
import { proseStyleVars, type ProseStyle } from '@/lib/prose-style';
import WordCell from '@/components/WordCell';

/** mm:ss / h:mm:ss label for a second offset (mirrors the server helper). */
function formatTimestamp(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const seconds = s % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${two(minutes)}:${two(seconds)}` : `${minutes}:${two(seconds)}`;
}

interface TranscriptReaderProps {
  segments: TranscriptSegment[];
  sourceUrl: string;
  pack: LanguageConfig;
  /** Resolved reader typography (#570). */
  prose: ProseStyle;
  /**
   * The lesson's stored segmentation (#289 4.2). A YouTube lesson's
   * `segmentWords` is built from the flattened transcript, which is exactly the
   * text of these cues, so the vocabulary covers them.
   */
  segmentation: WordSegmentation | null;
  knownWordsMap: Map<string, WordState>;
  wordHighlightMode?: WordHighlightMode;
  smartHintWords?: ReadonlySet<string> | null;
  /** Folded word -> pronunciation for the ruby layer (#289 4.4). */
  readings: Map<string, string> | null;
  annotationMode: AnnotationMode;
  highlightedPhrase: HighlightedPhrase;
  activeWord: ActiveReaderWord | null;
  activeSegmentIndex: number | null;
  /** Concordance search jump highlight, kept distinct from video-seek `activeSegmentIndex`. */
  concordanceSegmentIndex?: number | null;
  onWordClick: (
    word: string,
    sentence: string,
    source?: WordSource,
    occurrence?: string,
    options?: { isPhrase?: boolean },
  ) => void;
  onActivateWord: (word: ActiveReaderWord) => void;
  onClearPhrase: () => void;
  onSeek: (seconds: number, segmentIndex: number) => void;
  personalAnnotationsByBlock?: ReadonlyMap<number, ReaderAnnotation[]>;
  publicNoteCounts?: ReadonlyMap<number, number> | null;
  onOpenBlockCommunity?: (blockIndex: number) => void;
  onSelectionChange?: (selection: AnnotationSelection | null) => void;
}

/**
 * Renders a timestamped transcript. Each cue is one row: a clickable timestamp
 * (seeks the player) plus the cue's words, rendered with the exact same word
 * machinery as the markdown reader (splitWords + foldWord + stateClasses), so
 * known/unknown states, the translation drawer, and vocab actions all work
 * unchanged. `blockId` is the segment index — the same "exact instance clicked"
 * highlight the markdown reader uses per block.
 */
function TranscriptReader({
  segments,
  sourceUrl,
  pack,
  prose,
  segmentation,
  knownWordsMap,
  wordHighlightMode = 'saved',
  smartHintWords = null,
  readings,
  annotationMode,
  highlightedPhrase,
  activeWord,
  activeSegmentIndex,
  concordanceSegmentIndex = null,
  onWordClick,
  onActivateWord,
  onClearPhrase,
  onSeek,
  personalAnnotationsByBlock,
  publicNoteCounts,
  onOpenBlockCommunity,
  onSelectionChange,
}: TranscriptReaderProps) {
  const t = useTranslations('reader.markdown');
  // Whether the reading sits out of flow above the word, or in the line box
  // where ruby layout widens the word to fit it. See `annotationOverhang`.
  const overhangs = pack.pronunciation.annotationOverhang;
  return (
    <div
      // See the note on the reader article: the glyph shapes follow the
      // lesson's language, not the interface language.
      lang={pack.script.bcp47}
      dir={pack.script.direction}
      className={`reader-text mx-auto max-w-[46em] px-4 py-6 text-foreground sm:px-8 sm:py-8 ${readerWrapClass(pack)}`}
      // Same typography seam as the markdown article (#570): publish the custom
      // properties here and every cue below inherits them.
      data-paper-theme={prose.paperTheme}
      style={{
        maxWidth: 'var(--reader-max-width)',
        width: '100%',
        fontFamily: 'var(--reader-font-family)',
        fontSize: 'var(--reader-font-size)',
        letterSpacing: 'var(--reader-letter-spacing)',
        ...proseStyleVars(prose, pack),
      }}
      data-testid="transcript-reader"
    >
      {segments.map((segment, segmentIndex) => {
        const parts = splitWords(segment.text, pack, segmentation);
        const wordList = phraseHighlightTouchesBlock(segmentIndex, highlightedPhrase)
          ? parts.filter((p) => p.isWord).map((p) => p.text)
          : [];
        const phraseSet = computePhraseHighlightSetForBlock(
          segmentIndex,
          wordList.length,
          () => wordList,
          highlightedPhrase,
          pack,
        );
        const source: WordSource = {
          sourceUrl,
          startMs: Math.round(segment.start * 1000),
          endMs: Math.round(segment.end * 1000),
        };

        let wordIndex = -1;
        const isActiveSegment = activeSegmentIndex === segmentIndex;
        const isConcordanceSegment = concordanceSegmentIndex === segmentIndex;
        const blockAnnotations = personalAnnotationsByBlock?.get(segmentIndex);
        const publicNoteCount = publicNoteCounts?.get(segmentIndex) ?? 0;
        const segmentHighlightClass =
          isActiveSegment && isConcordanceSegment
            ? 'bg-[color-mix(in_srgb,var(--clay)_12%,transparent)] ring-2 ring-[var(--gold-lip)]'
            : isConcordanceSegment
              ? 'bg-[var(--gold-soft)] ring-1 ring-[var(--gold-lip)]'
              : isActiveSegment
                ? 'bg-[color-mix(in_srgb,var(--clay)_12%,transparent)]'
                : '';
        return (
          <div
            key={segmentIndex}
            data-testid="transcript-segment"
            data-segment-index={segmentIndex}
            data-block-index={segmentIndex}
            data-active-segment={isActiveSegment || undefined}
            data-concordance-segment={isConcordanceSegment || undefined}
            className={`group flex gap-3 rounded-lg px-2 py-1.5 transition-colors sm:gap-4 ${segmentHighlightClass}`}
          >
            <button
              type="button"
              data-testid="transcript-timestamp"
              onClick={() => onSeek(segment.start, segmentIndex)}
              title={t('playFromHere')}
              aria-label={t('playFrom', { time: formatTimestamp(segment.start) })}
              className="mt-1 flex h-fit shrink-0 items-center gap-1 rounded-md px-2 py-1 font-mono text-xs text-muted-foreground tabular-nums transition-colors select-none hover:bg-accent hover:text-foreground"
            >
              <Play className="h-3 w-3 opacity-70 transition-opacity sm:opacity-0 sm:group-hover:opacity-100" />
              {formatTimestamp(segment.start)}
            </button>
            {/* <p> so the reader's drag-select phrase lookup (closest('p')) works. */}
            <p
              className="flex-1"
              style={{
                lineHeight:
                  annotationMode !== 'off' && readings !== null
                    ? 'var(--reader-line-height-annotated)'
                    : 'var(--reader-line-height)',
              }}
            >
              {parts.map((part, partIndex) => {
                if (!part.isWord) {
                  return (
                    <span key={partIndex} data-leaf="">
                      {part.text}
                    </span>
                  );
                }
                wordIndex += 1;
                const thisIndex = wordIndex;
                const key = foldWord(part.text, pack);
                const state = lookupByVocabKeys(knownWordsMap, part.text, pack);
                const isSmartHint =
                  wordHighlightMode === 'smart' &&
                  !!smartHintWords &&
                  (smartHintWords.has(key) || smartHintWords.has(part.text.toLowerCase()));
                return (
                  <WordCell
                    key={partIndex}
                    text={part.text}
                    state={state}
                    highlightMode={wordHighlightMode}
                    isSmartHint={isSmartHint}
                    wordIndex={thisIndex}
                    annotationColor={annotationColorForWord(blockAnnotations, thisIndex)}
                    isActive={
                      activeWord?.blockId === segmentIndex && activeWord.wordIndex === thisIndex
                    }
                    isPhraseHighlighted={phraseSet.has(thisIndex)}
                    reading={wordReading(annotationMode, readings, key, state)}
                    readingOverhangs={overhangs}
                    onActivate={() => {
                      onClearPhrase();
                      onActivateWord({ blockId: segmentIndex, wordIndex: thisIndex });
                      onSelectionChange?.({
                        blockIndex: segmentIndex,
                        startWord: thisIndex,
                        endWord: thisIndex,
                        quoteText: part.text,
                      });
                      onWordClick(
                        part.text,
                        segment.text,
                        source,
                        `transcript:${segmentIndex}:${thisIndex}`,
                        { isPhrase: false },
                      );
                    }}
                  />
                );
              })}
              {publicNoteCount > 0 && onOpenBlockCommunity && (
                <CommunityNotePill
                  blockIndex={segmentIndex}
                  count={publicNoteCount}
                  onOpen={onOpenBlockCommunity}
                />
              )}
            </p>
          </div>
        );
      })}
    </div>
  );
}

export default memo(TranscriptReader);
