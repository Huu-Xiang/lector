import type { ReaderAnnotation } from '@/lib/annotations';
import type { LanguageConfig, WordSegmentation } from '@/lib/languages';
import type { WordState } from '@/types';
import type { AnnotationMode } from '../annotation';
import type { WordHighlightMode } from '../theme';
import type { AnnotationSelection } from '../types';
import type { HighlightedPhrase } from '../utils';
import type { ProseStyle } from '@/lib/prose-style';

/** The word the reader has focus on, addressed by its position in the article. */
export interface ActiveReaderWord {
  blockId: number;
  wordIndex: number;
}

export interface ReaderArticleProps {
  content: string;
  /** The lesson title in the reader bar; a first heading with the same text is not repeated. */
  title?: string;
  pack: LanguageConfig;
  /** Resolved reader typography (#570). */
  prose: ProseStyle;
  segmentation: WordSegmentation | null;
  knownWordsMap: Map<string, WordState>;
  wordHighlightMode?: WordHighlightMode;
  smartHintWords?: ReadonlySet<string> | null;
  readings: Map<string, string> | null;
  annotationMode: AnnotationMode;
  highlightedPhrase: HighlightedPhrase;
  /** Concordance jump target block offset (`data-block-id`), or null when none is highlighted. */
  highlightedBlockId?: number | null;
  activeWord: ActiveReaderWord | null;
  onWordClick: (
    word: string,
    sentence: string,
    source?: undefined,
    occurrence?: string,
    options?: { isPhrase?: boolean },
  ) => void;
  onActivateWord: (word: ActiveReaderWord) => void;
  onClearPhrase: () => void;
  personalAnnotationsByBlock?: ReadonlyMap<number, ReaderAnnotation[]>;
  publicNoteCounts?: ReadonlyMap<number, number> | null;
  onOpenBlockCommunity?: (blockIndex: number) => void;
  onSelectionChange?: (selection: AnnotationSelection | null) => void;
}
