'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useAppRouter as useRouter } from '@/lib/app-navigation';
import { useTranslations } from 'next-intl';
import { haptic, useIsNativeApp } from '@/lib/native-app';
import { CHAT_TOGGLE_EVENT } from '@/components/ChatWidget/constants';
import {
  ArrowLeft,
  MessageCircle,
  ChevronLeft,
  ChevronRight,
  Languages,
  SquarePen,
  X,
} from 'lucide-react';
import type { ReaderAnnotation } from '@/lib/annotations';
import { getLessonReadings, updateLessonProgress } from '@/lib/data-layer';
import {
  findMatchingBlockId,
  hasConcordanceJumpInSearch,
  readableBlockText,
  type ConcordanceJumpPayload,
} from '@/lib/concordance-jump';
import { createTrailingThrottle } from './throttle';
import { readerChromeHidden } from './chrome';
import {
  foldWord,
  getLanguageConfig,
  isValidLanguageCode,
  lookupByVocabKeys,
  makeWordSegmentation,
  tokenize,
} from '@/lib/languages';
import {
  extractPhraseCoordsFromRange,
  extractSentenceAtElement,
  findSelectionAnchorElement,
  parseSegmentWords,
  readableRangeText,
  readWordCoord,
  snapToWordBoundaries,
  splitWords,
  stripEdgePunctuation,
  type HighlightedPhrase,
  type PhraseHighlightSpan,
} from './utils';
import { usePhraseTouchSelection } from './usePhraseTouchSelection';
import { useActiveLanguage, useProseStyleSettings } from '@/utils/hooks';
import { resolveProseStyle } from '@/lib/prose-style';
import { MarkdownReaderProps } from './types';
import { Button } from '@/components/ui/button';
import WordCell from '@/components/WordCell';
import ReaderArticle, { type ActiveReaderWord } from './ReaderArticle';
import { ANNOTATION_MODES, type AnnotationMode } from './annotation';
import { SETTINGS_KEYS } from '@/app/(app)/settings/constants';
import TranscriptReader from './TranscriptReader';
import YouTubePlayer, { type SeekTarget } from '@/components/YouTubePlayer';
import type { TranscriptSegment, YouTubeSourceMeta } from '@/types';
import DailyGoalBadge from '@/components/DailyGoalBadge';

// Lesson block ids are markdown source offsets (>= 0) or transcript segment
// indices (>= 0); -1 marks the title, which sits outside both and can never
// collide with either when matching `activeWord`.
const TITLE_BLOCK_ID = -1;

export default function MarkdownReader({
  lesson,
  sectionTitle,
  onWordClick,
  wordPanelOpen = false,
  onClose,
  onClearSelection,
  onSaveText,
  onEditingChange,
  onProgress,
  knownWordsMap,
  prevLesson,
  nextLesson,
  headerAction,
  concordanceJump = null,
  onDismissConcordanceJump,
  chapterFooter,
  clearHighlightToken = 0,
  wordHighlightMode = 'saved',
  smartHintWords = null,
  annotations,
  publicNoteCounts = null,
  onOpenBlockCommunity,
  onSelectionChange,
}: MarkdownReaderProps) {
  const t = useTranslations('reader.markdown');
  const inApp = useIsNativeApp();
  const tChat = useTranslations('chat');
  const router = useRouter();
  const activeLang = useActiveLanguage();
  // Tokenize by the LESSON's language, not the active UI language: content
  // keeps its own script rules (e.g. the Afrikaans 'n article) even when it
  // renders while another language is active — reachable when the client and
  // server language settings disagree. Pre-#289 the word pattern was global,
  // which masked the difference.
  const pack =
    lesson.language && isValidLanguageCode(lesson.language)
      ? getLanguageConfig(lesson.language)
      : activeLang;
  // The lesson's stored segmentation (#289 4.2). Built once per lesson, not per
  // block: every block matches against the same vocabulary. Null for spaced
  // languages and for CJK imported before 4.2, and the tokenizer then falls
  // back to Intl.Segmenter, so an absent value is never an error.
  const segmentation = useMemo(
    () => makeWordSegmentation(parseSegmentWords(lesson.segmentWords)),
    [lesson.segmentWords],
  );
  // The title's words, tokenized the same way the body is, so each one can
  // reuse WordCell for lookup instead of rendering as plain text.
  const titleParts = useMemo(
    () => (sectionTitle === undefined ? splitWords(lesson.title, pack, segmentation) : []),
    [lesson.title, pack, sectionTitle, segmentation],
  );
  // Whether this language has pronunciations worth printing above the words
  // (#289 4.4). Opt-in per pack: a pack whose dictionary has sparse readings
  // would show ruby over a few words and nothing over the rest, which reads as
  // a bug rather than a feature.
  const supportsAnnotation = Boolean(pack.pronunciation.annotation);
  // Reader typography (#570). Resolved against the LESSON's pack for the same
  // reason the tokenizer is: a Japanese lesson keeps the leading Japanese needs
  // even when another language is the active one.
  const proseSettings = useProseStyleSettings();
  const prose = useMemo(() => resolveProseStyle(pack, proseSettings), [pack, proseSettings]);
  const [annotationMode, setAnnotationMode] = useState<AnnotationMode>('learning');
  const [readings, setReadings] = useState<Map<string, string> | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const [highlightedPhrase, setHighlightedPhrase] = useState<HighlightedPhrase>(null);
  // The single word the user last clicked (drawer target). Identified by its
  // block's source offset + word index within the block so we highlight the
  // exact instance clicked, not every occurrence of that spelling. Cleared
  // when a phrase is selected instead.
  const [activeWord, setActiveWord] = useState<ActiveReaderWord | null>(null);
  const [scrollPercentage, setScrollPercentage] = useState(0);
  const [isEditing, setIsEditing] = useState(false);
  const [chromeHidden, setChromeHidden] = useState(false);
  const [chromeLesson, setChromeLesson] = useState(lesson.id);
  if (chromeLesson !== lesson.id) {
    setChromeLesson(lesson.id);
    setChromeHidden(false);
  }
  const scrollAnchor = useRef(0);
  const headerRef = useRef<HTMLElement>(null);
  const hideChrome = inApp && chromeHidden && !isEditing && !wordPanelOpen;
  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!inApp || !header) return;
    const measure = () =>
      header.parentElement?.style.setProperty('--reader-header-height', `${header.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, [inApp]);
  const [draftContent, setDraftContent] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const personalAnnotationsByBlock = useMemo(() => {
    const grouped = new Map<number, ReaderAnnotation[]>();
    if (!annotations || annotations.length === 0) return grouped;
    for (const item of annotations) {
      const list = grouped.get(item.blockIndex);
      if (list) list.push(item);
      else grouped.set(item.blockIndex, [item]);
    }
    return grouped;
  }, [annotations]);

  // YouTube transcript lessons (#334): parse the stored segments + provenance.
  // A malformed/empty payload falls back to the ordinary markdown reader.
  const transcript = useMemo(() => {
    if (lesson.sourceType !== 'youtube') return null;
    try {
      const segments = lesson.segments ? (JSON.parse(lesson.segments) as TranscriptSegment[]) : [];
      const meta = lesson.sourceMeta ? (JSON.parse(lesson.sourceMeta) as YouTubeSourceMeta) : null;
      if (!Array.isArray(segments) || segments.length === 0 || !meta?.videoId) return null;
      return { segments, meta };
    } catch {
      return null;
    }
  }, [lesson.sourceType, lesson.segments, lesson.sourceMeta]);

  const [seekTarget, setSeekTarget] = useState<SeekTarget | null>(null);
  const [activeSegmentIndex, setActiveSegmentIndex] = useState<number | null>(null);
  const [highlightedBlockId, setHighlightedBlockId] = useState<number | null>(null);
  const [concordanceSegmentIndex, setConcordanceSegmentIndex] = useState<number | null>(null);
  const resolvedJumpRef = useRef<ConcordanceJumpPayload | null>(null);
  const hasConcordanceHighlight = highlightedBlockId !== null || concordanceSegmentIndex !== null;

  const clearConcordanceHighlight = useCallback(() => {
    setHighlightedBlockId(null);
    setConcordanceSegmentIndex(null);
    onDismissConcordanceJump?.();
  }, [onDismissConcordanceJump]);

  const handleReaderWordClick = useCallback<MarkdownReaderProps['onWordClick']>(
    (word, sentence, source, occurrence, options) => {
      if (hasConcordanceHighlight) clearConcordanceHighlight();
      onWordClick(word, sentence, source, occurrence, options);
    },
    [hasConcordanceHighlight, clearConcordanceHighlight, onWordClick],
  );

  // Reset local concordance highlights when switching to another lesson.
  useEffect(() => {
    setHighlightedBlockId(null);
    setConcordanceSegmentIndex(null);
    resolvedJumpRef.current = null;
  }, [lesson.id]);

  const seekNonce = useRef(0);
  const handleSeek = useCallback((seconds: number, segmentIndex: number) => {
    seekNonce.current += 1;
    setSeekTarget({ seconds, nonce: seekNonce.current });
    setActiveSegmentIndex(segmentIndex);
  }, []);

  // Editing rewrites the flattened text, which would desync the timestamped
  // segments — so transcript correction is disabled for MVP (#334 follow-up).
  const canEdit = !transcript && !!onSaveText;

  const startEdit = useCallback(() => {
    if (hasConcordanceHighlight) clearConcordanceHighlight();
    setDraftContent(lesson.textContent);
    setSaveError(null);
    setIsEditing(true);
    onEditingChange?.(true);
  }, [lesson.textContent, onEditingChange, hasConcordanceHighlight, clearConcordanceHighlight]);

  const cancelEdit = useCallback(() => {
    setIsEditing(false);
    setDraftContent('');
    setSaveError(null);
    onEditingChange?.(false);
  }, [onEditingChange]);

  const saveEdit = useCallback(async () => {
    if (!onSaveText) return;
    setIsSaving(true);
    setSaveError(null);
    try {
      await onSaveText(draftContent);
      setIsEditing(false);
      setDraftContent('');
      onEditingChange?.(false);
    } catch (err) {
      console.error('Failed to save lesson text:', err);
      setSaveError(err instanceof Error ? err.message : t('saveFailed'));
    } finally {
      setIsSaving(false);
    }
  }, [draftContent, onSaveText, onEditingChange, t]);

  // Restore the annotation preference after mount, never during render: the
  // server has no localStorage, so reading it in the initial state would give
  // the server and the client different markup and React would discard the
  // whole tree.
  useEffect(() => {
    const saved = localStorage.getItem(SETTINGS_KEYS.ANNOTATION_MODE);
    if (saved && (ANNOTATION_MODES as readonly string[]).includes(saved)) {
      setAnnotationMode(saved as AnnotationMode);
    }
  }, []);

  const cycleAnnotationMode = useCallback(() => {
    setAnnotationMode((current) => {
      const next =
        ANNOTATION_MODES[(ANNOTATION_MODES.indexOf(current) + 1) % ANNOTATION_MODES.length];
      localStorage.setItem(SETTINGS_KEYS.ANNOTATION_MODE, next);
      return next;
    });
  }, []);

  // Fetch the readings whenever the pack supports them, even while the mode is
  // 'off', so the toggle prints ruby at once instead of after a round trip.
  // Deliberately not gated on annotationMode: that would refetch on every
  // toggle and hand the blocks a new Map identity, which re-renders every one
  // of them.
  useEffect(() => {
    if (!supportsAnnotation) {
      setReadings(null);
      return;
    }
    let live = true;
    // Fails soft. No readings means no ruby, which is the pre-#289 reader — a
    // dictionary outage must not blank the text.
    const load = () => {
      getLessonReadings(lesson.id, pack.code)
        .then((map) => {
          if (live) setReadings(map);
        })
        .catch(() => {
          if (live) setReadings(null);
        });
    };
    load();

    // Ask again when the tab comes back. Nothing else in this effect can
    // re-run while the reader sits open, so a reader that loaded before a
    // language's dictionary shipped, or before a deploy changed where the
    // readings come from, kept an empty map until it remounted. That looked
    // exactly like the feature being broken, and a hard refresh was the only
    // cure.
    const onVisible = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      live = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
    // textContent is a dependency because an edit can introduce words the
    // cached set has no reading for. updateLesson drops the cache entry, so
    // this re-run fetches rather than reads the stale one.
  }, [lesson.id, lesson.textContent, pack.code, supportsAnnotation]);

  // Restore the last reading position from the lesson itself —
  // progress_scrollPosition is exactly what the scroll handler below saves.
  // (The old code read a `reading-position-*` settings key that nothing ever
  // wrote, so every partially-read lesson reopened at the top, #234.) The ref
  // guards re-runs so a prop refresh mid-read can't yank the viewport back.
  const restoredForLesson = useRef<string | null>(null);
  useEffect(() => {
    if (restoredForLesson.current === lesson.id) return;
    restoredForLesson.current = lesson.id;
    if (
      concordanceJump ||
      (typeof window !== 'undefined' && hasConcordanceJumpInSearch(window.location.search))
    ) {
      return;
    }
    if (containerRef.current && lesson.progress_scrollPosition > 0) {
      containerRef.current.scrollTop = lesson.progress_scrollPosition;
      scrollAnchor.current = containerRef.current.scrollTop;
    }
  }, [lesson.id, lesson.progress_scrollPosition, concordanceJump]);

  // Post-mount concordance jump: locate the matching rendered block (or
  // validated YouTube transcript segment), scroll it into view, and apply a
  // dismissible highlight (KTD8).
  useEffect(() => {
    if (!concordanceJump || concordanceJump.lessonId !== lesson.id || isEditing) return;
    if (resolvedJumpRef.current === concordanceJump) return;

    const root = containerRef.current;
    if (!root) return;

    if (transcript) {
      let targetIdx: number | null = null;
      if (
        typeof concordanceJump.segmentIndex === 'number' &&
        concordanceJump.segmentIndex >= 0 &&
        concordanceJump.segmentIndex < transcript.segments.length
      ) {
        targetIdx = concordanceJump.segmentIndex;
      } else {
        const blocks = transcript.segments.map((seg, idx) => ({
          blockId: idx,
          text: seg.text,
        }));
        targetIdx = findMatchingBlockId(blocks, concordanceJump, pack);
      }
      resolvedJumpRef.current = concordanceJump;
      if (targetIdx !== null) {
        setConcordanceSegmentIndex(targetIdx);
        setHighlightedBlockId(null);
        requestAnimationFrame(() => {
          root
            .querySelector<HTMLElement>(`[data-segment-index="${targetIdx}"]`)
            ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
      }
      return;
    }

    const elements = Array.from(root.querySelectorAll<HTMLElement>('[data-block-id]'));
    if (elements.length === 0) return;
    const blocks = elements
      .map((el) => {
        const rawId = el.getAttribute('data-block-id');
        const blockId = rawId !== null ? Number(rawId) : NaN;
        const text = readableBlockText(el);
        return Number.isFinite(blockId) && text ? { blockId, text } : null;
      })
      .filter((item): item is { blockId: number; text: string } => item !== null);

    resolvedJumpRef.current = concordanceJump;
    const matchedId = findMatchingBlockId(blocks, concordanceJump, pack);
    if (matchedId !== null) {
      setHighlightedBlockId(matchedId);
      setConcordanceSegmentIndex(null);
      requestAnimationFrame(() => {
        root
          .querySelector<HTMLElement>(`[data-block-id="${matchedId}"]`)
          ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }
  }, [concordanceJump, lesson.id, lesson.textContent, transcript, isEditing, pack]);

  // Dismiss concordance highlight on Escape when the translation drawer is closed.
  useEffect(() => {
    if (!hasConcordanceHighlight || wordPanelOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        clearConcordanceHighlight();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [hasConcordanceHighlight, wordPanelOpen, clearConcordanceHighlight]);

  // Persist scroll progress at most once per second (trailing edge, latest
  // position wins) instead of one PUT per scroll event (#234); pending state
  // is flushed on unmount/lesson change so the final position isn't lost.
  const progressWriter = useMemo(
    () =>
      createTrailingThrottle((scrollTop: number, percentage: number) => {
        updateLessonProgress(lesson.id, { scrollPosition: scrollTop, percentComplete: percentage });
      }, 1000),
    [lesson.id],
  );
  useEffect(() => () => progressWriter.flush(), [progressWriter]);

  // Save scroll position on scroll (skip while a concordance jump highlight is active
  // so inspecting an occurrence near the bottom does not overwrite real reading progress).
  const handleScroll = useCallback(() => {
    if (!containerRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = containerRef.current;
    const percentage = Math.max(
      0,
      Math.min(100, Math.round((scrollTop / (scrollHeight - clientHeight)) * 100) || 0),
    );
    setScrollPercentage(percentage);
    if (inApp && window.matchMedia('(width < 40rem)').matches) {
      const delta = scrollTop - scrollAnchor.current;
      if (delta > 12 || delta < -8 || scrollTop < 32) {
        setChromeHidden((hidden) => readerChromeHidden(scrollTop, delta, hidden));
        scrollAnchor.current = scrollTop;
      }
    }
    if (hasConcordanceHighlight) return;
    progressWriter(scrollTop, percentage);
    if (!isEditing) onProgress?.(percentage);
  }, [progressWriter, onProgress, isEditing, hasConcordanceHighlight, inApp]);

  useEffect(() => {
    const root = containerRef.current;
    const end = endRef.current;
    if (!onProgress || isEditing || !root || !end || typeof IntersectionObserver === 'undefined')
      return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting && root.scrollTop <= 1) onProgress(100, true);
      },
      { root },
    );
    observer.observe(end);
    return () => observer.disconnect();
  }, [isEditing, lesson.id, onProgress]);

  const findSentence = useCallback(
    (element: HTMLElement): string => extractSentenceAtElement(element, pack),
    [pack],
  );

  // The words of a selected phrase, folded, in document order.
  //
  // Splits with the pack's tokenizer rather than on whitespace. Chinese writes
  // no spaces, so a whitespace split returned the whole phrase as one token,
  // computePhraseHighlightSet compared that token against single words, and no
  // phrase ever highlighted in an unspaced script (#213).
  const phraseWords = useCallback(
    (text: string): string[] =>
      tokenize(text, pack, segmentation)
        .filter((token) => token.isWord)
        .map((token) => foldWord(token.text, pack)),
    [pack, segmentation],
  );

  const clearPhraseHighlight = useCallback(() => {
    setHighlightedPhrase(null);
  }, []);

  // A drag ends with a click on the common ancestor; it must not undo the phrase it just made.
  const lastPhraseAt = useRef(0);
  const handleBlankClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (isEditing) return;
      if (Date.now() - lastPhraseAt.current < 500) return;
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) return;
      const target = event.target as HTMLElement;
      if (target.closest('[data-leaf], a, button, input, textarea, video, iframe')) return;
      setChromeHidden(false);
      if (hasConcordanceHighlight) clearConcordanceHighlight();
      if (onClearSelection) {
        clearPhraseHighlight();
        setActiveWord(null);
        onSelectionChange?.(null);
        onClearSelection();
      }
    },
    [
      onClearSelection,
      onSelectionChange,
      hasConcordanceHighlight,
      isEditing,
      clearConcordanceHighlight,
      clearPhraseHighlight,
    ],
  );

  // Drop the word/phrase highlight when the drawer closes (Esc, the X, or a
  // click away), so a dismissed lookup doesn't leave the reader marked up.
  // Only acts on close — opening/re-targeting keeps whatever was just set.
  // Clear before paint: a passive cleanup can replace a word node after a
  // keyboard user has already focused it, sending their next keypress to body.
  useLayoutEffect(() => {
    if (!wordPanelOpen) {
      setActiveWord(null);
      setHighlightedPhrase(null);
    }
  }, [wordPanelOpen, clearHighlightToken]);

  // Opening the drawer narrows the page, so bring the looked-up word back into view.
  const wasPanelOpen = useRef(false);
  useEffect(() => {
    if (wordPanelOpen && !wasPanelOpen.current) {
      requestAnimationFrame(() => {
        document
          .querySelector('[data-active-word], [data-phrase-highlighted]')
          ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
    }
    wasPanelOpen.current = wordPanelOpen;
  }, [wordPanelOpen]);

  // Look up a selected phrase, whichever gesture selected it.
  //
  // A phrase means two or more words. Counted with the tokenizer, not by
  // looking for a space, so the check holds in an unspaced script (#213).
  const lookUpPhrase = useCallback(
    (text: string, wordElement: HTMLElement | null, coords?: PhraseHighlightSpan['coords']) => {
      const cleaned = stripEdgePunctuation(text, pack, segmentation) || text.trim();
      const words = phraseWords(cleaned);
      if (words.length < 2) return;

      // Clear browser selection but apply our own visual highlight. The
      // single-word active highlight gives way to the phrase highlight.
      window.getSelection()?.removeAllRanges();
      lastPhraseAt.current = Date.now();
      setActiveWord(null);
      setHighlightedPhrase(coords ? { words, coords } : { words });

      if (coords && coords.startBlockId >= 0) {
        if (coords.startBlockId === coords.endBlockId) {
          onSelectionChange?.({
            blockIndex: coords.startBlockId,
            startWord: coords.startWordIndex,
            endWord: coords.endWordIndex,
            quoteText: cleaned,
          });
        } else {
          // Annotation coordinates belong to a single block; clamp cross-block selections to the start block.
          const startBlockEl = containerRef.current?.querySelector<HTMLElement>(
            `[data-block-id="${coords.startBlockId}"], [data-segment-index="${coords.startBlockId}"]`,
          );
          const wordEls = startBlockEl
            ? Array.from(startBlockEl.querySelectorAll<HTMLElement>('[data-word-index]'))
            : [];
          const lastInBlock = wordEls.at(-1);
          const lastIdx = lastInBlock
            ? Number(lastInBlock.getAttribute('data-word-index'))
            : coords.startWordIndex;
          const firstInRange = wordEls.find(
            (el) => Number(el.getAttribute('data-word-index')) >= coords.startWordIndex,
          );
          let blockQuote = cleaned;
          if (firstInRange && lastInBlock) {
            const subRange = document.createRange();
            subRange.setStartBefore(firstInRange);
            subRange.setEndAfter(lastInBlock);
            const spaced = pack.script.kind !== 'cjk-unspaced';
            const subText = stripEdgePunctuation(
              readableRangeText(subRange, spaced).trim(),
              pack,
              segmentation,
            );
            if (subText) blockQuote = subText;
          }
          onSelectionChange?.({
            blockIndex: coords.startBlockId,
            startWord: coords.startWordIndex,
            endWord: Number.isFinite(lastIdx)
              ? Math.max(coords.startWordIndex, lastIdx)
              : coords.startWordIndex,
            quoteText: blockQuote,
          });
        }
      } else {
        onSelectionChange?.(null);
      }

      // Resolve merged sentence context & YouTube provenance for transcript phrases.
      let sentence = wordElement ? findSentence(wordElement) : '';
      let source: { sourceUrl: string; startMs: number; endMs: number } | undefined;
      if (transcript && coords) {
        const startSeg = transcript.segments[coords.startBlockId];
        const endSeg = transcript.segments[coords.endBlockId];
        if (startSeg) {
          const slice = transcript.segments.slice(
            coords.startBlockId,
            Math.max(coords.startBlockId, coords.endBlockId) + 1,
          );
          const sep = pack.script.kind === 'cjk-unspaced' ? '' : ' ';
          sentence = slice.map((s) => s.text.trim()).join(sep);
          source = {
            sourceUrl: transcript.meta.sourceUrl,
            startMs: Math.round(startSeg.start * 1000),
            endMs: Math.round((endSeg ?? startSeg).end * 1000),
          };
        }
      }

      handleReaderWordClick(cleaned, sentence, source, undefined, { isPhrase: true });
    },
    [
      handleReaderWordClick,
      onSelectionChange,
      phraseWords,
      findSentence,
      transcript,
      pack,
      segmentation,
    ],
  );

  // Handle text selection for phrases
  const handleMouseUp = useCallback(() => {
    if (isEditing) return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;

    const range = selection.getRangeAt(0);
    // Ignore selections made in UI chrome (concordance chip, YouTube link, header).
    const anchorEl = findSelectionAnchorElement(selection, range);
    if (!anchorEl || !anchorEl.closest('.reader-text')) return;

    const spaced = pack.script.kind !== 'cjk-unspaced';
    // Read via readableRangeText rather than selection.toString() so timestamp
    // buttons are excluded and cross-cue word separation stays consistent
    // across browsers without mutating the live range.
    const rawText = readableRangeText(range, spaced).trim();
    if (!rawText || phraseWords(rawText).length < 2) return;

    // Snap to word boundaries
    // Same segmentation the render used, or a phrase drag snaps to boundaries
    // the reader never drew (#289 4.2).
    const snappedText = snapToWordBoundaries(selection, pack, segmentation);
    if (!snappedText) return;

    const coords = extractPhraseCoordsFromRange(selection.getRangeAt(0), containerRef.current);
    lookUpPhrase(snappedText, anchorEl, coords);
  }, [isEditing, lookUpPhrase, phraseWords, pack, segmentation]);

  // The touch gesture reports its endpoint spans, so the phrase text comes from
  // the DOM between them. That keeps the spacing of the rendered text, which a
  // join of the word list would not in an unspaced script.
  const handleTouchPhrase = useCallback(
    (first: HTMLElement, last: HTMLElement) => {
      const range = document.createRange();
      range.setStartBefore(first);
      range.setEndAfter(last);
      const spaced = pack.script.kind !== 'cjk-unspaced';
      const startCoord = readWordCoord(first);
      const endCoord = readWordCoord(last);
      const coords =
        startCoord && endCoord
          ? {
              startBlockId: startCoord.blockId,
              startWordIndex: startCoord.wordIndex,
              endBlockId: endCoord.blockId,
              endWordIndex: endCoord.wordIndex,
            }
          : undefined;
      lookUpPhrase(readableRangeText(range, spaced).trim(), first, coords);
    },
    [lookUpPhrase, pack.script.kind],
  );

  usePhraseTouchSelection(containerRef, handleTouchPhrase);

  return (
    <div className="reader-page reader-immersive flex h-full min-h-0 flex-col bg-card print:block print:h-auto">
      {/* Header */}
      <header
        ref={headerRef}
        data-chrome-hidden={hideChrome ? 'true' : 'false'}
        className={`reader-header flex shrink-0 items-center justify-between gap-1 border-b border-border px-2 pb-1.5 sm:px-4 sm:pb-2 print:border-0 print:px-0 ${inApp ? 'bg-card/85 pt-[env(safe-area-inset-top)] backdrop-blur-md max-sm:gap-0 max-sm:px-1' : 'pt-1.5 sm:pt-2'}`}
      >
        <button
          onClick={onClose}
          disabled={isEditing}
          aria-label={t('back')}
          className="flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-lg text-muted-foreground transition-colors hover:bg-accent active:opacity-60 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent sm:px-3 print:hidden"
        >
          {inApp ? (
            <ChevronLeft className="size-7 text-primary" strokeWidth={2.25} />
          ) : (
            <ArrowLeft className="h-5 w-5" />
          )}
          <span className="hidden sm:inline">{t('back')}</span>
        </button>

        <h1
          className={`reader-text mx-1 min-w-0 flex-1 truncate text-center text-sm font-medium text-foreground sm:mx-2 sm:text-lg print:mx-0 print:text-left print:text-2xl print:font-bold ${inApp ? 'max-sm:text-[17px] max-sm:font-semibold' : ''}`}
        >
          {(() => {
            if (sectionTitle !== undefined) return sectionTitle;
            let wordIndex = -1;
            return titleParts.map((part, index) => {
              if (!part.isWord) {
                return (
                  <span key={index} data-leaf="">
                    {part.text}
                  </span>
                );
              }
              wordIndex += 1;
              const thisIndex = wordIndex;
              const state = lookupByVocabKeys(knownWordsMap, part.text, pack);
              const titleKey = foldWord(part.text, pack);
              const titleSmartHint =
                wordHighlightMode === 'smart' &&
                !!smartHintWords &&
                (smartHintWords.has(titleKey) || smartHintWords.has(part.text.toLowerCase()));
              return (
                <WordCell
                  key={index}
                  text={part.text}
                  state={state}
                  highlightMode={wordHighlightMode}
                  isSmartHint={titleSmartHint}
                  isActive={
                    activeWord?.blockId === TITLE_BLOCK_ID && activeWord.wordIndex === thisIndex
                  }
                  onActivate={(text) => {
                    clearPhraseHighlight();
                    setActiveWord({ blockId: TITLE_BLOCK_ID, wordIndex: thisIndex });
                    handleReaderWordClick(text, lesson.title.trim());
                  }}
                />
              );
            });
          })()}
        </h1>

        {isEditing ? (
          <div className="flex items-center gap-2 print:hidden">
            <Button
              variant="ghost"
              size="sm"
              onClick={cancelEdit}
              disabled={isSaving}
              data-testid="edit-text-cancel"
            >
              {t('cancel')}
            </Button>
            <Button size="sm" onClick={saveEdit} disabled={isSaving} data-testid="edit-text-save">
              {isSaving ? t('saving') : t('saveChanges')}
            </Button>
          </div>
        ) : (
          <div
            className={`flex shrink-0 items-center gap-1 sm:gap-2 print:hidden ${inApp ? 'max-sm:gap-0' : ''}`}
          >
            <div className={inApp ? 'hidden sm:block' : undefined}>
              <DailyGoalBadge compact />
            </div>
            <div className="hidden text-sm text-muted-foreground sm:block">{scrollPercentage}%</div>
            {supportsAnnotation && (
              <button
                onClick={cycleAnnotationMode}
                data-testid="annotation-mode-button"
                title={t('pronunciation', { mode: t(`annotation.${annotationMode}`) })}
                aria-label={t('pronunciation', { mode: t(`annotation.${annotationMode}`) })}
                className={`flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg transition-colors hover:bg-accent active:opacity-60 sm:px-2 ${
                  annotationMode === 'off' ? 'text-muted-foreground/50' : 'text-muted-foreground'
                }`}
              >
                <Languages className="h-5 w-5" />
                <span className="hidden text-xs sm:inline">
                  {t(`annotation.${annotationMode}`)}
                </span>
              </button>
            )}
            {inApp && (
              <button
                type="button"
                aria-label={tChat('open')}
                data-testid="native-chat"
                className="flex size-11 shrink-0 items-center justify-center text-foreground active:opacity-60 max-sm:order-2"
                onClick={() => {
                  void haptic();
                  window.dispatchEvent(new Event(CHAT_TOGGLE_EVENT));
                }}
              >
                <MessageCircle className="size-[22px]" aria-hidden />
              </button>
            )}
            {typeof headerAction === 'function'
              ? headerAction(inApp && canEdit ? startEdit : undefined)
              : headerAction}
            {canEdit && (
              <button
                onClick={startEdit}
                data-testid="edit-text-button"
                title={t('editText')}
                aria-label={t('editText')}
                className={`flex min-h-11 min-w-11 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent active:opacity-60 ${inApp ? 'max-sm:hidden' : ''}`}
              >
                <SquarePen className="h-5 w-5" />
              </button>
            )}
          </div>
        )}
      </header>

      {/* Content */}
      {inApp && (
        <div
          data-testid="reader-progress-hairline"
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-[env(safe-area-inset-top)] z-40 h-[1.5px] origin-left bg-primary/80 sm:hidden print:hidden"
          style={{ transform: `scaleX(${scrollPercentage / 100})` }}
        />
      )}
      <div
        ref={containerRef}
        onScroll={handleScroll}
        onMouseUp={handleMouseUp}
        onClick={handleBlankClick}
        className="reader-scroll-pane min-h-0 flex-1 overflow-auto overscroll-y-contain pb-[env(safe-area-inset-bottom)] print:block print:h-auto print:overflow-visible"
      >
        {hasConcordanceHighlight && !isEditing && (
          <div
            data-testid="concordance-highlight-chip"
            className="sticky top-2 z-20 mx-auto flex w-fit items-center gap-2 rounded-full border border-[var(--gold-lip)] bg-card/95 px-3 py-1 text-xs font-medium text-foreground shadow-sm backdrop-blur print:hidden"
          >
            <span>
              {concordanceJump?.q
                ? t('jumpHighlightQuery', { query: concordanceJump.q })
                : t('jumpHighlight')}
            </span>
            <button
              type="button"
              onClick={clearConcordanceHighlight}
              data-testid="dismiss-concordance-highlight"
              aria-label={t('dismissHighlight')}
              title={t('dismissHighlight')}
              className="grid size-5 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}
        {isEditing ? (
          <div className="mx-auto max-w-[38em] px-4 py-8 sm:px-8 sm:py-12">
            <textarea
              data-testid="edit-text-textarea"
              value={draftContent}
              onChange={(e) => setDraftContent(e.target.value)}
              disabled={isSaving}
              autoFocus
              spellCheck={false}
              className="min-h-[60vh] w-full resize-y rounded-lg border border-input bg-background p-4 font-mono text-base leading-relaxed text-foreground focus:border-ring focus:ring-1 focus:ring-ring focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
            />
            {saveError && (
              <p data-testid="edit-text-error" className="mt-2 text-sm text-destructive">
                {saveError}
              </p>
            )}
            <p className="mt-2 text-xs text-muted-foreground">{t('editHint')}</p>
          </div>
        ) : transcript ? (
          <>
            <div className="sticky top-0 z-10 mx-auto max-w-[46em] bg-card px-4 pt-4 pb-2 sm:px-8">
              <YouTubePlayer videoId={transcript.meta.videoId} seekTarget={seekTarget} />
              <a
                href={transcript.meta.sourceUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-2 block text-xs text-muted-foreground hover:text-foreground hover:underline"
              >
                {transcript.meta.captionKind === 'asr' ? t('captionsAuto') : t('captionsCreator')}
                {transcript.meta.channel ? ` · ${transcript.meta.channel}` : ''} ·{' '}
                {t('openOnYouTube')}
              </a>
            </div>
            <TranscriptReader
              segments={transcript.segments}
              sourceUrl={transcript.meta.sourceUrl}
              pack={pack}
              prose={prose}
              segmentation={segmentation}
              knownWordsMap={knownWordsMap}
              wordHighlightMode={wordHighlightMode}
              smartHintWords={smartHintWords}
              readings={readings}
              annotationMode={annotationMode}
              highlightedPhrase={highlightedPhrase}
              activeWord={activeWord}
              activeSegmentIndex={activeSegmentIndex}
              concordanceSegmentIndex={concordanceSegmentIndex}
              onWordClick={handleReaderWordClick}
              onActivateWord={setActiveWord}
              onClearPhrase={clearPhraseHighlight}
              onSeek={handleSeek}
              personalAnnotationsByBlock={personalAnnotationsByBlock}
              publicNoteCounts={publicNoteCounts}
              onOpenBlockCommunity={onOpenBlockCommunity}
              onSelectionChange={onSelectionChange}
            />
          </>
        ) : (
          <ReaderArticle
            content={lesson.textContent}
            title={lesson.title}
            pack={pack}
            prose={prose}
            segmentation={segmentation}
            knownWordsMap={knownWordsMap}
            wordHighlightMode={wordHighlightMode}
            smartHintWords={smartHintWords}
            readings={readings}
            annotationMode={annotationMode}
            highlightedPhrase={highlightedPhrase}
            highlightedBlockId={highlightedBlockId}
            activeWord={activeWord}
            onWordClick={handleReaderWordClick}
            onActivateWord={setActiveWord}
            onClearPhrase={clearPhraseHighlight}
            personalAnnotationsByBlock={personalAnnotationsByBlock}
            publicNoteCounts={publicNoteCounts}
            onOpenBlockCommunity={onOpenBlockCommunity}
            onSelectionChange={onSelectionChange}
          />
        )}

        {!isEditing && <div ref={endRef} className="h-px" aria-hidden />}
        {!isEditing && chapterFooter}
        {/* Prev/Next navigation at bottom */}
        {!isEditing && (prevLesson || nextLesson) && (
          <div className="mx-auto flex max-w-[38em] items-center justify-between gap-4 px-4 pb-16 sm:px-8 print:hidden">
            {prevLesson ? (
              <button
                onClick={() => router.push(`/read/${prevLesson.id}`)}
                className="flex items-center gap-2 rounded-lg px-4 py-3 text-sm text-muted-foreground transition-colors hover:bg-accent"
              >
                <ChevronLeft className="h-4 w-4" />
                <span className="max-w-[12em] truncate">{prevLesson.title}</span>
              </button>
            ) : (
              <div />
            )}
            {nextLesson ? (
              <button
                onClick={() => router.push(`/read/${nextLesson.id}`)}
                className="flex items-center gap-2 rounded-lg px-4 py-3 text-sm text-muted-foreground transition-colors hover:bg-accent"
              >
                <span className="max-w-[12em] truncate">{nextLesson.title}</span>
                <ChevronRight className="h-4 w-4" />
              </button>
            ) : (
              <div />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
