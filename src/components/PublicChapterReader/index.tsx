'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
} from 'react';
import Link from 'next/link';
import { Loader2, X } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { apiUrl } from '@/lib/api-base';

interface PublicChapterReaderProps {
  language: string;
  slug?: string;
  paragraphs: string[];
  hardWords: string[];
  registerHref: string;
  /** Optional initial active paragraph index (used in unit tests to verify keyboard mode). */
  initialActiveParagraph?: number | null;
}

export interface PublicGlossResponse {
  kind: 'word' | 'phrase';
  text: string;
  meaning: string;
  pos?: string;
  phonetic?: string;
  lemma?: string;
  note?: string;
  literalBreakdown?: string;
  senses?: Array<{ pos?: string; gloss: string }>;
  source: 'dictionary' | 'ai';
  cached?: boolean;
}

interface LookupSelection {
  kind: 'word' | 'phrase';
  text: string;
  sentence: string;
}

type LookupState =
  | { status: 'loading'; selection: LookupSelection }
  | { status: 'ready'; selection: LookupSelection; result: PublicGlossResponse }
  | {
      status: 'rate_limited';
      selection: LookupSelection;
      fallback: PublicGlossResponse | null;
    }
  | { status: 'error'; selection: LookupSelection };

const WORD_RE = /[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*/gu;
const WORD_SPLIT = /([\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*)/gu;
const CJK_CHAR_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const SENTENCE_END_RE = /[.!?。！？]/;
const MAX_PHRASE_CHARS = 160;
const MAX_SENTENCE_CHARS = 500;

/**
 * Extracts the word at `offset` inside `text`, returning null when clicking
 * whitespace or punctuation. Pure helper so it can be unit-tested cleanly.
 */
export function extractWordAtOffset(text: string, offset: number): string | null {
  if (!text || offset < 0 || offset > text.length) return null;
  WORD_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WORD_RE.exec(text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (offset >= start && offset <= end) {
      return match[0];
    }
    if (start > offset) break;
  }
  return null;
}

/** Extracts the sentence containing `offset` inside `paragraph`, bounded to 500 chars. */
export function extractSentenceAroundOffset(paragraph: string, offset: number): string {
  const clean = paragraph.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= MAX_SENTENCE_CHARS && !SENTENCE_END_RE.test(clean)) return clean;

  const clamped = Math.max(0, Math.min(offset, paragraph.length));
  let start = 0;
  for (let i = clamped - 1; i >= 0; i--) {
    if (SENTENCE_END_RE.test(paragraph[i])) {
      start = i + 1;
      break;
    }
  }
  let end = paragraph.length;
  for (let i = clamped; i < paragraph.length; i++) {
    if (SENTENCE_END_RE.test(paragraph[i])) {
      end = i + 1;
      break;
    }
  }
  return paragraph.slice(start, end).replace(/\s+/g, ' ').trim().slice(0, MAX_SENTENCE_CHARS);
}

/** Checks whether a highlighted string represents a multi-word or CJK phrase. */
export function isPhraseCandidate(raw: string): boolean {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (text.length < 2 || text.length > MAX_PHRASE_CHARS) return false;
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length >= 2) return true;
  const cjkCount = text.match(CJK_CHAR_RE)?.length ?? 0;
  return cjkCount >= 2;
}

/** Extracts a phrase + its paragraph sentence when a non-collapsed selection sits inside `container`. */
export function extractSelectedPhrase(
  selection: Selection | null,
  container: HTMLElement | null,
): { text: string; sentence: string } | null {
  if (!selection || !container || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer)) return null;

  const text = selection.toString().replace(/\s+/g, ' ').trim();
  if (!isPhraseCandidate(text)) return null;

  const anchorEl =
    range.startContainer.nodeType === (typeof Node !== 'undefined' ? Node.ELEMENT_NODE : 1)
      ? (range.startContainer as HTMLElement)
      : range.startContainer.parentElement;
  const paragraph = anchorEl?.closest('p')?.textContent ?? text;
  const offset = paragraph.indexOf(text);
  const sentence =
    offset >= 0
      ? extractSentenceAroundOffset(paragraph, offset)
      : paragraph.replace(/\s+/g, ' ').trim().slice(0, MAX_SENTENCE_CHARS);
  return { text, sentence };
}

function wordAndSentenceAtPoint(x: number, y: number): { word: string; sentence: string } | null {
  if (typeof document === 'undefined') return null;

  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };

  let node: Node | null = null;
  let offset = -1;

  if (typeof doc.caretPositionFromPoint === 'function') {
    const pos = doc.caretPositionFromPoint(x, y);
    if (pos) {
      node = pos.offsetNode;
      offset = pos.offset;
    }
  } else if (typeof doc.caretRangeFromPoint === 'function') {
    const range = doc.caretRangeFromPoint(x, y);
    if (range) {
      node = range.startContainer;
      offset = range.startOffset;
    }
  }

  if (
    node &&
    node.nodeType === (typeof Node !== 'undefined' ? Node.TEXT_NODE : 3) &&
    typeof node.textContent === 'string'
  ) {
    const word = extractWordAtOffset(node.textContent, offset);
    if (!word) return null;
    const paragraph = node.parentElement?.closest('p')?.textContent ?? node.textContent;
    return {
      word,
      sentence: extractSentenceAroundOffset(paragraph, offset),
    };
  }
  return null;
}

/**
 * Progressive-enhancement chapter reader for public free-book SEO pages.
 * Renders clean, lightweight <p> paragraphs during SSR (zero per-word <button>
 * bloat). Pointer taps and phrase selections query `/api/public-gloss` for real
 * localized explanations; keyboard focus expands only the active paragraph into
 * native <button> word controls for full keyboard access.
 */
export default function PublicChapterReader({
  language,
  slug = '',
  paragraphs,
  hardWords,
  registerHref,
  initialActiveParagraph = null,
}: PublicChapterReaderProps) {
  const t = useTranslations('publicBooks');
  const locale = useLocale();
  const [lookup, setLookup] = useState<LookupState | null>(null);
  const [activeParagraph, setActiveParagraph] = useState<number | null>(initialActiveParagraph);
  const hardSet = useMemo(() => new Set(hardWords.map((w) => w.toLowerCase())), [hardWords]);
  const chapterRef = useRef<HTMLDivElement | null>(null);
  const paragraphRefs = useRef<Array<HTMLParagraphElement | null>>([]);
  const pendingFocusParagraph = useRef<number | null>(null);
  const isPointerDown = useRef(false);
  const suppressNextClick = useRef(false);
  const cacheRef = useRef<Map<string, PublicGlossResponse>>(new Map());
  const abortRef = useRef<AbortController | null>(null);
  const touchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (activeParagraph !== null && pendingFocusParagraph.current === activeParagraph) {
      pendingFocusParagraph.current = null;
      paragraphRefs.current[activeParagraph]?.querySelector('button')?.focus();
    }
  }, [activeParagraph]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (touchTimerRef.current) clearTimeout(touchTimerRef.current);
    };
  }, []);

  const runLookup = useCallback(
    async (selection: LookupSelection) => {
      const cacheKey = `${locale}:${selection.kind}:${selection.text.toLowerCase()}`;
      const cached = cacheRef.current.get(cacheKey);
      if (cached) {
        setLookup({ status: 'ready', selection, result: cached });
        return;
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setLookup({ status: 'loading', selection });

      try {
        const res = await fetch(apiUrl('/api/public-gloss'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            language,
            slug,
            text: selection.text,
            sentence: selection.sentence,
            type: selection.kind,
            targetLocale: locale,
          }),
        });

        if (controller.signal.aborted) return;

        if (res.status === 429) {
          const data = (await res.json().catch(() => ({}))) as {
            fallback?: PublicGlossResponse | null;
          };
          setLookup({
            status: 'rate_limited',
            selection,
            fallback: data.fallback ?? null,
          });
          return;
        }

        if (!res.ok) {
          setLookup({ status: 'error', selection });
          return;
        }

        const result = (await res.json()) as PublicGlossResponse;
        cacheRef.current.set(cacheKey, result);
        setLookup({ status: 'ready', selection, result });
      } catch {
        if (controller.signal.aborted) return;
        setLookup({ status: 'error', selection });
      }
    },
    [language, locale, slug],
  );

  const checkPhraseSelection = useCallback(() => {
    const sel = typeof window !== 'undefined' ? window.getSelection() : null;
    const phrase = extractSelectedPhrase(sel, chapterRef.current);
    if (!phrase) return false;
    suppressNextClick.current = true;
    void runLookup({ kind: 'phrase', text: phrase.text, sentence: phrase.sentence });
    return true;
  }, [runLookup]);

  useEffect(() => {
    const onSelectionChange = () => {
      if (touchTimerRef.current) clearTimeout(touchTimerRef.current);
      touchTimerRef.current = setTimeout(() => {
        if (!isPointerDown.current) {
          checkPhraseSelection();
        }
      }, 220);
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange);
    };
  }, [checkPhraseSelection]);

  const handleChapterClick = (e: MouseEvent<HTMLDivElement>) => {
    if (suppressNextClick.current) {
      suppressNextClick.current = false;
      return;
    }
    if ((e.target as HTMLElement | null)?.closest('button')) return;
    const hit = wordAndSentenceAtPoint(e.clientX, e.clientY);
    if (hit) {
      void runLookup({ kind: 'word', text: hit.word, sentence: hit.sentence });
    }
  };

  const handleParagraphFocus = (pIdx: number, e: FocusEvent<HTMLParagraphElement>) => {
    if (isPointerDown.current || e.target !== e.currentTarget) return;
    pendingFocusParagraph.current = pIdx;
    setActiveParagraph(pIdx);
  };

  const selectedWord = lookup?.selection.kind === 'word' ? lookup.selection.text : null;

  return (
    <div className="space-y-4">
      <p className="rounded-lg border border-border bg-muted/40 px-3.5 py-2 text-xs text-muted-foreground">
        {t('previewHint')}
      </p>

      {lookup && (
        <div
          role="region"
          aria-live="polite"
          data-testid="public-chapter-popover"
          className="sticky top-3 z-20 flex items-start justify-between gap-3 rounded-xl border border-primary/40 bg-card p-4 shadow-md"
        >
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-baseline gap-2">
              <p lang={language} className="font-serif text-lg font-bold text-foreground">
                {lookup.selection.text}
              </p>
              <span className="rounded-full bg-[var(--primary-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--primary-text)]">
                {lookup.selection.kind === 'phrase'
                  ? t('previewPhraseBadge')
                  : t('previewWordBadge')}
              </span>
              {lookup.status === 'ready' && lookup.result.phonetic && (
                <span className="text-xs text-muted-foreground">{lookup.result.phonetic}</span>
              )}
              {lookup.status === 'ready' && lookup.result.pos && (
                <span className="text-xs font-medium text-muted-foreground">
                  {lookup.result.pos}
                </span>
              )}
            </div>

            {lookup.status === 'loading' && (
              <p
                data-testid="public-chapter-loading"
                className="flex items-center gap-2 text-sm text-muted-foreground"
              >
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                {t('previewLoading')}
              </p>
            )}

            {lookup.status === 'ready' && (
              <div className="space-y-1.5" data-testid="public-chapter-result">
                <p className="text-sm font-medium text-foreground">{lookup.result.meaning}</p>
                {lookup.result.literalBreakdown && (
                  <p className="text-xs text-muted-foreground">{lookup.result.literalBreakdown}</p>
                )}
                {lookup.result.note && (
                  <p className="text-xs text-muted-foreground">{lookup.result.note}</p>
                )}
              </div>
            )}

            {lookup.status === 'rate_limited' && (
              <div className="space-y-1.5" data-testid="public-chapter-rate-limited">
                {lookup.fallback && (
                  <p className="text-sm font-medium text-foreground">{lookup.fallback.meaning}</p>
                )}
                <p className="text-xs text-muted-foreground">{t('previewRateLimited')}</p>
              </div>
            )}

            {lookup.status === 'error' && (
              <p data-testid="public-chapter-error" className="text-xs text-muted-foreground">
                {t('previewError')}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2">
              <span className="text-xs text-muted-foreground">{t('previewSavePrompt')}</span>
              <Link
                href={registerHref}
                className="inline-block rounded-lg bg-primary px-3 py-1 text-xs font-semibold text-primary-foreground hover:opacity-90"
              >
                {t('continueCta')}
              </Link>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setLookup(null)}
            aria-label="Close"
            className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <div
        ref={chapterRef}
        lang={language}
        onMouseDown={() => {
          isPointerDown.current = true;
          suppressNextClick.current = false;
        }}
        onMouseUp={() => {
          isPointerDown.current = false;
          checkPhraseSelection();
        }}
        onTouchStart={() => {
          isPointerDown.current = true;
          suppressNextClick.current = false;
        }}
        onTouchEnd={() => {
          isPointerDown.current = false;
          checkPhraseSelection();
        }}
        onKeyDown={() => {
          isPointerDown.current = false;
        }}
        onClick={handleChapterClick}
        className="cursor-pointer space-y-4 font-serif text-lg leading-8"
        data-testid="book-chapter"
      >
        {paragraphs.map((paragraph, pIdx) => {
          const isExpanded = activeParagraph === pIdx;
          return (
            <p
              key={pIdx}
              ref={(el) => {
                paragraphRefs.current[pIdx] = el;
              }}
              tabIndex={isExpanded ? undefined : 0}
              onFocus={(e) => handleParagraphFocus(pIdx, e)}
            >
              {isExpanded
                ? paragraph.split(WORD_SPLIT).map((part, i) => {
                    if (!part) return null;
                    const isWord = /^[\p{L}\p{M}]/u.test(part);
                    if (!isWord) return <span key={i}>{part}</span>;
                    const isHard = hardSet.has(part.toLowerCase());
                    const isSelected = selectedWord === part;
                    return (
                      <button
                        key={i}
                        type="button"
                        onClick={() =>
                          void runLookup({
                            kind: 'word',
                            text: part,
                            sentence: extractSentenceAroundOffset(
                              paragraph,
                              paragraph.indexOf(part),
                            ),
                          })
                        }
                        className={`inline cursor-pointer rounded px-0.5 text-left transition-colors ${
                          isSelected
                            ? 'bg-primary/20 ring-1 ring-primary'
                            : isHard
                              ? 'underline decoration-primary/50 decoration-dotted underline-offset-4 hover:bg-primary/10'
                              : 'hover:bg-accent'
                        }`}
                      >
                        {part}
                      </button>
                    );
                  })
                : paragraph}
            </p>
          );
        })}
      </div>
    </div>
  );
}
