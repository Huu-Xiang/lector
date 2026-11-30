import {
  countWords as countWordsForPack,
  normalizeText,
  refineSegmentForms,
  tokenizeWords,
  type LanguageConfig,
} from './languages';
import { analyseJapanese } from './ja-morphology';

export { richHtmlToMarkdown as htmlToMarkdown } from './html-content';

// Delegates to the per-pack seam in languages/tokenizer (#289): spaced
// scripts keep the historical whitespace count; unspaced CJK swaps in a real
// token count in Phase 4 without touching the callers here.
export function countWords(text: string, pack?: LanguageConfig): number {
  return countWordsForPack(text, pack);
}

/**
 * The lesson's segmentation vocabulary as a JSON string, or NULL (#289 4.2).
 *
 * Segmenting once at write time is the point: the reader cannot run a quality
 * segmenter, and re-running even ICU on every render wastes work. The stored
 * value is the DISTINCT word forms, so its size tracks the lesson's vocabulary
 * rather than its length — a long text with a small vocabulary stays small.
 *
 * Returns NULL for every spaced pack. Whitespace is already an exact answer
 * there, and a list would be pure bloat. Callers store the NULL as-is; the
 * reader then falls back to `Intl.Segmenter`, so a missing value is never an
 * error.
 */
export function buildSegmentWords(
  text: string,
  pack?: LanguageConfig,
  knownWord?: ((word: string) => boolean) | null,
): string | null {
  if (pack?.script.kind !== 'cjk-unspaced') return null;
  const normalized = normalizeText(text);

  // Japanese takes a morphological analyser instead of ICU. ICU severs a kanji
  // stem from its okurigana, so 読んでいました becomes 読 | んで | いま | した and
  // the reader draws spans that match no dictionary headword. See
  // ja-morphology.ts. A null answer means the analyser is unavailable, and ICU
  // serves as it did before.
  const analysed =
    pack.code === 'ja' ? analyseJapanese(normalized)?.map((token) => token.surface) : undefined;

  const forms = new Set<string>();
  const surfaces = analysed ?? tokenizeWords(normalized, pack).map((token) => token.text);
  // Single characters are the longest-match fallback anyway, so storing them
  // buys nothing and would dominate the list for a Chinese text.
  const kept =
    knownWord && pack.code !== 'ja' && !analysed
      ? refineSegmentForms(surfaces, knownWord)
      : surfaces.filter((form) => form.length > 1);
  for (const form of kept) forms.add(form);
  if (forms.size === 0) return null;
  return JSON.stringify([...forms]);
}
