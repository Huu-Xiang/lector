'use client';

import { ArrowDownUp, ChevronRight, SlidersHorizontal, X } from 'lucide-react';
import Link from 'next/link';
import OfflineImage from '@/components/OfflineImage';
import { useEffect, useRef, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { buttonVariants, Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { useIsNativeApp } from '@/lib/native-app';
import { haptic, onNativeRefresh } from '@/lib/native-app';
import { useIsNativePhone } from '@/lib/use-native-phone';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog';
import {
  QUERY_SCOPES,
  addLibraryBook,
  addReadingFeedArticle,
  getReadingFeedCached,
  peekReadingFeed,
  peekSettingCached,
  getSettingCached,
  type LibraryBook,
  type ReadingFeedArticle,
} from '@/lib/data-layer';
import { cachedCatalog, loadCatalog } from '@/lib/catalog-cache';
import BookReviewLink from '@/components/BookReviewLink';
import DescriptionToggle from '@/components/DescriptionToggle';
import { useShowDescriptions } from '@/lib/show-descriptions';
import LevelTags from '@/components/LevelTags';
import { useArticleDescriptions } from '@/lib/article-descriptions';
import { languageDisplayName } from '@/lib/language-names';
import { displayLanguage, translationFor } from '@/lib/display-language';
import { nativeLanguageFromLocale } from '@/lib/languages';
import { trackProductEvent } from '@/lib/product-analytics';
import {
  CEFR_LEVELS,
  examLabels,
  levelFor,
  setReadingLevel,
  type CefrLevel,
} from '@/lib/reading-level';
import { useActiveLanguage } from '@/utils/hooks';
import { useQueryRefresh } from '@/lib/use-query-refresh';
import { readingMinutes } from '@/lib/reading-time';
import {
  LIBRARY_CATEGORIES,
  LIBRARY_LENGTHS,
  buildCuratedShelves,
  type LibraryLength,
  categoryCounts,
  levelsWithBooks,
  matchesFilters,
  type LibraryCategory,
} from '@/lib/library-filter';

// Only 'en' and 'fr' have a working reading-feed source today (see
// api/src/lib/reading-feed/sources/index.ts); every other target language
// shows only the Books tab.
const FEED_INTERESTS = ['news', 'travel', 'science'] as const;
type FeedInterest = (typeof FEED_INTERESTS)[number];
const FEED_LANGUAGES = new Set(['en', 'fr']);

type TabId = 'books' | FeedInterest;
type BookSort = 'default' | 'short' | 'long';
const FILTERS_OPEN_KEY = 'readfox-free-books-filters-open';

function sumCounts(counts: Record<LibraryCategory, number>): number {
  return Object.values(counts).reduce((a, b) => a + b, 0);
}

export default function FreeBooksModal({
  isOpen,
  onClose,
  onAdded,
}: {
  isOpen: boolean;
  onClose: () => void;
  onAdded: () => void;
}) {
  const t = useTranslations('library.freeBooks');
  const inApp = useIsNativeApp();
  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={`flex max-w-2xl flex-col overflow-hidden ${inApp ? 'max-h-[calc(100dvh-env(safe-area-inset-top)-env(safe-area-inset-bottom)-1.5rem)]' : 'max-h-[85vh]'}`}
      >
        <div
          className={`flex shrink-0 items-center justify-between border-b border-border ${inApp ? 'px-3' : 'px-6 py-4'}`}
        >
          <DialogTitle className={inApp ? 'text-base' : undefined}>{t('title')}</DialogTitle>
          <DialogClose
            className={buttonVariants({
              variant: 'ghost',
              size: 'icon',
              className: inApp && 'size-11',
            })}
            aria-label={t('close')}
          >
            <X className="h-5 w-5" />
          </DialogClose>
        </div>
        <FreeBooksContent isOpen={isOpen} onAdded={onAdded} />
      </DialogContent>
    </Dialog>
  );
}

export function FreeBooksContent({
  isOpen = true,
  onAdded,
  presentation = 'modal',
  onReady,
}: {
  isOpen?: boolean;
  onAdded?: () => void;
  presentation?: 'modal' | 'books' | 'feed';
  onReady?: () => void;
}) {
  const t = useTranslations('library.freeBooks');
  const tl = useTranslations('readingLevel');
  const format = useFormatter();
  const locale = useLocale();
  const activeLang = useActiveLanguage();
  const [books, setBooks] = useState<LibraryBook[] | null>(() => cachedCatalog(activeLang.code));
  const [failed, setFailed] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [native, setNative] = useState<string>(locale);
  const [yourLevel, setYourLevel] = useState<CefrLevel | null>(null);
  const [filter, setFilter] = useState<CefrLevel | 'all'>('all');
  const [readingInterests, setReadingInterests] = useState<string[]>([]);
  const [tab, setTab] = useState<TabId | null>(() => {
    if (presentation !== 'feed') return 'books';
    const interests = peekSettingCached<string[]>('readingInterests');
    return (
      (interests?.find((interest) => (FEED_INTERESTS as readonly string[]).includes(interest)) as
        | FeedInterest
        | undefined) ?? 'news'
    );
  });
  const [query, setQuery] = useState('');
  const [length, setLength] = useState<LibraryLength>('all');
  const nativeApp = useIsNativeApp();
  const compact = nativeApp || presentation !== 'modal';
  const [refresh, setRefresh] = useState(0);
  const [profileRefresh, setProfileRefresh] = useState(0);
  const initializedProfile = useRef('');
  useQueryRefresh([QUERY_SCOPES.feed, QUERY_SCOPES.collections, QUERY_SCOPES.catalog], () =>
    setRefresh((value) => value + 1),
  );
  useQueryRefresh([QUERY_SCOPES.settings], () => setProfileRefresh((value) => value + 1));
  useEffect(() => {
    if (!nativeApp || !isOpen) return;
    return onNativeRefresh(() => {
      setRefresh((value) => value + 1);
      setProfileRefresh((value) => value + 1);
    });
  }, [nativeApp, isOpen]);
  const nativePhone = useIsNativePhone();
  const [sort, setSort] = useState<BookSort>('default');
  const [filtersOpen, setFiltersOpen] = useState(presentation === 'books');

  useEffect(() => {
    try {
      setFiltersOpen(presentation === 'books' || localStorage.getItem(FILTERS_OPEN_KEY) === '1');
    } catch {
      // storage unavailable: keep the filters folded
    }
  }, [presentation]);

  function toggleFilters() {
    setFiltersOpen((open) => {
      try {
        localStorage.setItem(FILTERS_OPEN_KEY, open ? '0' : '1');
      } catch {
        // storage unavailable: the choice lasts until the dialog closes
      }
      return !open;
    });
  }
  const [category, setCategory] = useState<LibraryCategory | 'all'>('all');
  const [feed, setFeed] = useState<ReadingFeedArticle[] | null>(() =>
    tab && tab !== 'books' ? (peekReadingFeed(activeLang.code, tab) ?? null) : null,
  );
  const [feedFailed, setFeedFailed] = useState(false);
  const languageName = languageDisplayName(activeLang.code, locale, activeLang.name);
  const [showDescriptions] = useShowDescriptions();
  const described = useArticleDescriptions(
    (feed ?? []).map((article) => article.id),
    native,
    activeLang.code,
  );
  const titleFor = (book: LibraryBook) => translationFor(book.titles, native) || book.title;

  const feedAvailable = FEED_LANGUAGES.has(activeLang.code);
  const availableFeedInterests = feedAvailable ? FEED_INTERESTS : [];
  const chosenFeedInterests = readingInterests.filter((id): id is FeedInterest =>
    (availableFeedInterests as readonly string[]).includes(id),
  );
  const otherFeedInterests = availableFeedInterests.filter(
    (id) => !chosenFeedInterests.includes(id),
  );
  const tabOrder: TabId[] =
    presentation === 'books'
      ? []
      : presentation === 'feed'
        ? [...chosenFeedInterests, ...otherFeedInterests]
        : [...chosenFeedInterests, 'books', ...otherFeedInterests];

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    Promise.all([
      getSettingCached<string>('nativeLanguage').catch(() => undefined),
      getSettingCached<Record<string, string>>('readingLevels').catch(() => undefined),
      getSettingCached<string[]>('readingInterests').catch(() => undefined),
    ]).then(([ownLanguage, levels, savedInterests]) => {
      if (cancelled) return;
      setNative(
        displayLanguage(ownLanguage || nativeLanguageFromLocale(navigator.language), locale),
      );
      const level = levelFor(levels, activeLang.code);
      const interests = Array.isArray(savedInterests) ? savedInterests : [];
      setYourLevel(level);
      setReadingInterests(interests);
      const profileKey = `${activeLang.code}:${locale}:${presentation}`;
      if (initializedProfile.current !== profileKey) {
        initializedProfile.current = profileKey;
        setFilter(level ?? 'all');
        const firstAvailable = interests.find((id) =>
          (FEED_INTERESTS as readonly string[]).includes(id),
        );
        if (presentation === 'books' || !FEED_LANGUAGES.has(activeLang.code)) {
          setTab(presentation === 'feed' ? 'news' : 'books');
        } else {
          setTab(
            (firstAvailable as FeedInterest | undefined) ??
              (presentation === 'feed' ? 'news' : 'books'),
          );
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, activeLang.code, locale, presentation, profileRefresh]);

  useEffect(() => {
    if (!isOpen || presentation === 'feed') return;
    let cancelled = false;
    setBooks(cachedCatalog(activeLang.code));
    setFailed(false);
    loadCatalog(activeLang.code)
      .then((list) => !cancelled && setBooks(list))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [isOpen, activeLang.code, presentation, refresh]);

  useEffect(() => {
    if (!isOpen || !tab || tab === 'books') return;
    if (!FEED_LANGUAGES.has(activeLang.code)) {
      setFeed([]);
      return;
    }
    let cancelled = false;
    setFeed(peekReadingFeed(activeLang.code, tab) ?? null);
    setFeedFailed(false);
    getReadingFeedCached(activeLang.code, tab)
      .then((list) => !cancelled && setFeed(list))
      .catch(() => !cancelled && setFeedFailed(true));
    return () => {
      cancelled = true;
    };
  }, [isOpen, tab, activeLang.code, refresh]);

  useEffect(() => {
    const ready = presentation === 'books' ? books !== null || failed : feed !== null || feedFailed;
    if (ready) onReady?.();
  }, [presentation, books, failed, feed, feedFailed, onReady]);

  async function add(book: LibraryBook) {
    setAdding(book.slug);
    try {
      await addLibraryBook(activeLang.code, book.slug);
      trackProductEvent({
        event: 'content_selected',
        language: activeLang.code,
        feature: 'library',
        publicBook: `${activeLang.code}/${book.slug}`,
      });
      setBooks(
        (list) => list?.map((b) => (b.slug === book.slug ? { ...b, added: true } : b)) ?? null,
      );
      toast.success(t('added', { title: titleFor(book) }));
      onAdded?.();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('errAdd'));
    } finally {
      setAdding(null);
    }
  }

  async function addArticle(article: ReadingFeedArticle) {
    setAdding(article.id);
    try {
      await addReadingFeedArticle(article.id);
      trackProductEvent({ event: 'content_selected', language: activeLang.code, feature: 'feed' });
      toast.success(t('feedAdded', { title: article.title }));
      onAdded?.();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('feedErrAdd'));
    } finally {
      setAdding(null);
    }
  }

  function pickLevel(level: CefrLevel | 'all') {
    setFilter(level);
    if (level === 'all' || level === yourLevel) return;
    setYourLevel(level);
    setReadingLevel(activeLang.code, level).catch(() => {});
  }

  const allBooks = books ?? [];
  const searching = query.trim() !== '';
  const levels = CEFR_LEVELS.filter((level) => allBooks.some((book) => book.level === level));
  const levelFilter = filter !== 'all' && levels.includes(filter) ? filter : 'all';
  const counts = categoryCounts(allBooks, {
    query,
    level: searching ? 'all' : levelFilter,
    length,
  });
  const presentCategories = LIBRARY_CATEGORIES.filter((c) =>
    allBooks.some((book) => book.category === c),
  );
  const activeCategory = category;
  const levelsInCategory = levelsWithBooks(allBooks, activeCategory);
  const current = levelFilter !== 'all' && levelsInCategory.has(levelFilter) ? levelFilter : 'all';
  const activeFilters =
    (!searching && current !== 'all' ? 1 : 0) +
    (activeCategory !== 'all' ? 1 : 0) +
    (length !== 'all' ? 1 : 0);
  const matching = allBooks.filter((book) =>
    matchesFilters(book, {
      query,
      level: searching ? 'all' : current,
      category: activeCategory,
      length,
    }),
  );
  const sorted =
    sort === 'default'
      ? matching
      : [...matching].sort((a, b) =>
          sort === 'short' ? a.wordCount - b.wordCount : b.wordCount - a.wordCount,
        );
  const shownLevels = levels.filter((level) => sorted.some((book) => book.level === level));
  const timeLabel = (book: LibraryBook) => {
    const minutes = readingMinutes(book.wordCount, activeLang.code);
    return minutes >= 60
      ? t('readingHours', { hours: Math.round(minutes / 60) })
      : t('readingMinutes', { minutes });
  };

  const examLine = (level: CefrLevel) =>
    examLabels(activeLang.code, level, native, locale, (exam, score) =>
      tl(`exam.${exam}`, { score }),
    ).join(' · ');

  return (
    <>
      {tabOrder.length > 1 && (
        <div
          className={`flex gap-1 border-b border-border ${nativePhone ? 'shrink-0' : ''} ${presentation !== 'modal' ? 'mb-3' : compact ? 'px-3' : 'px-6 pt-3'}`}
          data-testid="free-books-tabs"
        >
          {tabOrder.map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={tab === id}
              onClick={() => {
                if (nativePhone && tab !== id) void haptic();
                setTab(id);
              }}
              data-testid={`free-books-tab-${id}`}
              className={`rounded-t-lg px-3 py-2 text-sm font-medium transition-colors ${compact ? 'min-h-11' : ''} ${
                tab === id
                  ? 'border-b-2 border-primary text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {t(`tab.${id}`)}
            </button>
          ))}
        </div>
      )}
      {tab === 'books' ? (
        <div
          className={`${presentation === 'modal' ? 'min-h-0 overflow-y-auto' : ''} ${presentation !== 'modal' ? '' : compact ? 'px-3 py-2' : 'px-6 py-4'}`}
          data-testid="free-books-list"
        >
          {!compact && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-muted-foreground">
                {t('intro', { language: languageName })}
              </p>
              <DescriptionToggle />
            </div>
          )}
          {failed && <p className="text-sm text-destructive">{t('errLoad')}</p>}
          {!failed && books === null && (
            <p className="text-sm text-muted-foreground">{t('loading')}</p>
          )}
          {books?.length === 0 && (
            <p className="text-sm text-muted-foreground" data-testid="free-books-empty">
              {t('none', { language: languageName })}
            </p>
          )}
          {(books?.length ?? 0) > 0 && (
            <div
              className={`mb-3 flex gap-2 ${nativePhone ? 'shrink-0' : ''} ${compact ? 'items-stretch' : ''}`}
            >
              <Input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t('search')}
                aria-label={t('search')}
                className={`min-w-0 flex-1 ${compact ? 'min-h-11' : ''}`}
                data-testid="free-books-search"
              />
              {compact ? (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={<Button variant="outline" size="icon-lg" />}
                    aria-label={t('sortLabel')}
                    data-testid="free-books-sort-menu"
                  >
                    <ArrowDownUp aria-hidden />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-max min-w-36">
                    <DropdownMenuRadioGroup
                      value={sort}
                      onValueChange={(value) => setSort(value as BookSort)}
                    >
                      <DropdownMenuRadioItem className="min-h-11" value="default">
                        {t('sortDefault')}
                      </DropdownMenuRadioItem>
                      <DropdownMenuRadioItem className="min-h-11" value="short">
                        {t('sortShort')}
                      </DropdownMenuRadioItem>
                      <DropdownMenuRadioItem className="min-h-11" value="long">
                        {t('sortLong')}
                      </DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : (
                <Select
                  value={sort}
                  onChange={(event) => setSort(event.target.value as BookSort)}
                  aria-label={t('sortLabel')}
                  wrapperClassName="w-32 shrink-0 sm:w-40"
                  data-testid="free-books-sort"
                >
                  <option value="default">{t('sortDefault')}</option>
                  <option value="short">{t('sortShort')}</option>
                  <option value="long">{t('sortLong')}</option>
                </Select>
              )}
              <Button
                type="button"
                variant={filtersOpen ? 'secondary' : 'outline'}
                onClick={toggleFilters}
                aria-expanded={filtersOpen}
                className={compact ? 'min-w-11 px-2' : undefined}
                data-testid="free-books-filters-toggle"
              >
                <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                <span className={compact ? 'sr-only' : undefined}>{t('filters')}</span>
                {activeFilters > 0 && (
                  <span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground">
                    {activeFilters}
                  </span>
                )}
              </Button>
            </div>
          )}
          {shownLevels.length === 0 && allBooks.length > 0 && (
            <p className="text-sm text-muted-foreground" data-testid="free-books-no-match">
              {searching ? t('noMatch', { query: query.trim() }) : t('noMatchFilters')}
            </p>
          )}
          {filtersOpen && levels.length > 0 && !searching && (
            <div className="mb-3 flex flex-wrap gap-2" data-testid="free-books-levels">
              {(['all', ...levels] as const).map((level) => (
                <button
                  key={level}
                  type="button"
                  aria-pressed={current === level}
                  disabled={level !== 'all' && !levelsInCategory.has(level)}
                  onClick={() => pickLevel(level)}
                  data-testid={`free-books-level-${level}`}
                  className={`shrink-0 rounded-xl border px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-40 ${
                    current === level
                      ? 'border-primary bg-[var(--primary-soft)] text-[var(--primary-text)]'
                      : 'border-border bg-background text-foreground hover:bg-accent'
                  }`}
                >
                  {level === 'all' ? tl('all') : `${level} · ${tl(`names.${level}`)}`}
                  {level === yourLevel && (
                    <span className="ml-1 text-xs text-muted-foreground">({tl('yours')})</span>
                  )}
                </button>
              ))}
            </div>
          )}
          {filtersOpen && presentCategories.length > 1 && (
            <div
              className="mb-4 flex flex-wrap gap-2"
              role="group"
              aria-label={t('categoryFilter')}
              data-testid="free-books-categories"
            >
              {(['all', ...presentCategories] as const).map((id) => {
                const total = id === 'all' ? sumCounts(counts) : counts[id];
                const selected = activeCategory === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={selected}
                    disabled={id !== 'all' && total === 0}
                    onClick={() => setCategory(id)}
                    data-testid={`free-books-category-${id}`}
                    className={`rounded-full border px-3 py-1 text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-40 ${
                      selected
                        ? 'border-primary bg-[var(--primary-soft)] text-[var(--primary-text)]'
                        : 'border-border bg-background text-foreground hover:bg-accent'
                    }`}
                  >
                    {id === 'all' ? t('categoryAll') : t(`categories.${id}`)}
                    <span className="ml-1 text-xs text-muted-foreground">{total}</span>
                  </button>
                );
              })}
            </div>
          )}
          {filtersOpen && allBooks.length > 0 && (
            <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label={t('lengthFilter')}>
              {LIBRARY_LENGTHS.map((id) => (
                <Button
                  key={id}
                  size="sm"
                  variant={length === id ? 'secondary' : 'outline'}
                  className="rounded-full"
                  aria-pressed={length === id}
                  data-testid={`free-books-length-${id}`}
                  onClick={() => setLength(id)}
                >
                  {t(`length.${id}`)}
                </Button>
              ))}
            </div>
          )}
          {['en', 'fr', 'es', 'zh'].includes(activeLang.code) && (
            <Link
              href="/discover"
              className="mb-4 block rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm text-primary"
              data-testid="free-books-discover"
            >
              {t('discoverShortcut')}
            </Link>
          )}
          {!searching &&
            filter === 'all' &&
            category === 'all' &&
            length === 'all' &&
            buildCuratedShelves(allBooks).map((shelf) => (
              <section key={shelf.id} className="mb-5" data-testid={`free-books-shelf-${shelf.id}`}>
                <h3 className="mb-2 text-sm font-semibold">{t(`shelves.${shelf.id}`)}</h3>
                <ul className="flex gap-3 overflow-x-auto pb-2">
                  {shelf.books.map((book) => (
                    <li key={book.slug} className="w-28 shrink-0">
                      <Button
                        variant="ghost"
                        className="h-auto w-full flex-col items-start gap-2 p-1 text-left whitespace-normal"
                        disabled={book.added || adding !== null}
                        onClick={() => {
                          if (nativePhone) void haptic();
                          void add(book);
                        }}
                        aria-label={`${t('add')}: ${titleFor(book)}`}
                        data-testid={`shelf-${shelf.id}-${book.slug}`}
                      >
                        {book.cover ? (
                          <OfflineImage
                            src={book.cover.url}
                            width={104}
                            height={139}
                            alt=""
                            loading="lazy"
                            className="aspect-[3/4] w-full rounded-md bg-muted object-cover"
                          />
                        ) : (
                          <span className="aspect-[3/4] w-full rounded-md bg-muted" />
                        )}
                        <span className="line-clamp-2 text-xs font-semibold">{titleFor(book)}</span>
                        <span className="text-xs text-muted-foreground">
                          {book.level} ·{' '}
                          {book.added
                            ? t('addedLabel')
                            : adding === book.slug
                              ? t('adding')
                              : timeLabel(book)}
                        </span>
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          {shownLevels.map((level) => {
            const exams = examLine(level);
            return (
              <section key={level} className="mb-5" data-testid={`free-books-group-${level}`}>
                <h3 className="text-sm font-bold text-foreground">
                  {level} · {tl(`names.${level}`)}
                </h3>
                {!compact && exams && (
                  <p className="mb-2 text-xs text-muted-foreground" title={tl('approx')}>
                    {exams}
                  </p>
                )}
                <ul className={compact ? 'divide-y divide-border' : 'space-y-3'}>
                  {sorted
                    .filter((book) => book.level === level)
                    .map((book) => {
                      const shownTitle = titleFor(book);
                      const blurb = translationFor(book.blurbs, native);
                      const details = (
                        <>
                          {shownTitle !== book.title && (
                            <p className="text-xs text-muted-foreground">
                              {tl('original', { title: book.title })}
                            </p>
                          )}
                          <p className="text-sm text-muted-foreground">
                            {book.author}
                            {book.category && ` · ${t(`categories.${book.category}`)}`}
                          </p>
                          {(compact || showDescriptions) && blurb && (
                            <p className="mt-1 text-sm text-foreground">{blurb}</p>
                          )}
                          <p className="mt-1 text-xs text-muted-foreground">
                            {t('size', {
                              words: format.number(book.wordCount),
                              lessons: format.number(book.lessonCount),
                            })}
                            {' · '}
                            {timeLabel(book)}
                            {' · '}
                            <BookReviewLink
                              native={native}
                              title={book.title}
                              author={book.author}
                              nativeTitle={shownTitle}
                            />
                            {' · '}
                            <a
                              href={book.sourceUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="underline"
                            >
                              {book.sourceName}
                            </a>
                          </p>
                        </>
                      );
                      return (
                        <li
                          key={book.slug}
                          className={
                            compact
                              ? 'flex items-start gap-2 py-2'
                              : 'flex flex-wrap items-start gap-x-4 gap-y-3 rounded-xl border border-border bg-card p-4 sm:flex-nowrap'
                          }
                          data-testid={`free-book-${book.slug}`}
                        >
                          {book.cover && (
                            <OfflineImage
                              width={56}
                              height={75}
                              sizes={compact ? '36px' : '56px'}
                              src={book.cover.url}
                              alt=""
                              loading="lazy"
                              data-testid="free-book-cover"
                              className={`aspect-[3/4] shrink-0 rounded-md bg-muted object-cover ${compact ? 'w-9' : 'w-12 sm:w-14'}`}
                            />
                          )}
                          <div
                            className={
                              compact
                                ? 'min-w-0 flex-1'
                                : 'min-w-0 flex-1 basis-[calc(100%-4.75rem)] sm:basis-0'
                            }
                          >
                            {compact ? (
                              <details className="group">
                                <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1 [&::-webkit-details-marker]:hidden">
                                  <span className="min-w-0 flex-1">
                                    <span className="block text-sm leading-snug font-semibold">
                                      {shownTitle}
                                    </span>
                                    <span className="block truncate text-xs text-muted-foreground">
                                      {book.author}
                                    </span>
                                  </span>
                                  <ChevronRight
                                    className="size-3 shrink-0 text-muted-foreground group-open:rotate-90"
                                    aria-hidden
                                  />
                                </summary>
                                <div className="space-y-1 pb-2">{details}</div>
                              </details>
                            ) : (
                              <>
                                <h4 className="font-semibold text-foreground">{shownTitle}</h4>
                                {details}
                              </>
                            )}
                          </div>
                          <Button
                            size={compact ? 'default' : 'sm'}
                            className={
                              nativePhone
                                ? 'native-free-book-add min-h-11 min-w-11 p-0 text-xs'
                                : compact
                                  ? 'min-w-11 px-2 text-xs'
                                  : 'ml-16 sm:ml-0'
                            }
                            variant={nativePhone ? 'ghost' : book.added ? 'outline' : 'default'}
                            disabled={book.added || adding !== null}
                            onClick={() => {
                              if (nativePhone) void haptic();
                              void add(book);
                            }}
                            data-testid={`free-book-add-${book.slug}`}
                          >
                            <span
                              className={
                                nativePhone
                                  ? 'inline-flex h-8 items-center rounded-full bg-[var(--primary-soft)] px-4 font-semibold text-primary'
                                  : 'contents'
                              }
                            >
                              {book.added
                                ? t('addedLabel')
                                : adding === book.slug
                                  ? t('adding')
                                  : t('add')}
                            </span>
                          </Button>
                        </li>
                      );
                    })}
                </ul>
              </section>
            );
          })}
          {!compact && levels.length > 0 && (
            <p className="text-xs text-muted-foreground">{tl('approx')}</p>
          )}
        </div>
      ) : (
        <div
          className={`${presentation === 'modal' ? 'min-h-0 overflow-y-auto' : ''} ${presentation !== 'modal' ? '' : compact ? 'px-3 py-2' : 'px-6 py-4'}`}
          data-testid="reading-feed-list"
        >
          {!compact && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-muted-foreground">
                {t('feedIntro', { interest: t(`tab.${tab}`), language: languageName })}
              </p>
              <DescriptionToggle />
            </div>
          )}
          {feedFailed && <p className="text-sm text-destructive">{t('feedErrLoad')}</p>}
          {!feedFailed && feed === null && (
            <p className="text-sm text-muted-foreground">{t('feedLoading')}</p>
          )}
          {feed?.length === 0 && (
            <p className="text-sm text-muted-foreground" data-testid="reading-feed-empty">
              {t('feedNone')}
            </p>
          )}
          <ul className="space-y-3">
            {feed?.map((article) => (
              <li
                key={article.id}
                className="flex items-start justify-between gap-4 rounded-xl border border-border bg-card p-4"
                data-testid={`reading-feed-article-${article.id}`}
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="font-semibold text-foreground">
                      {described[article.id]?.title ?? article.title}
                    </h4>
                    <LevelTags language={activeLang.code} level={article.level} native={native} />
                  </div>
                  {described[article.id] && (
                    <>
                      <p className="text-xs text-muted-foreground">
                        {tl('original', { title: article.title })}
                      </p>
                      {showDescriptions && (
                        <p className="mt-1 text-sm text-foreground">
                          {described[article.id].summary}
                        </p>
                      )}
                    </>
                  )}
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t('feedSize', { words: format.number(article.wordCount) })}
                    {' · '}
                    {new Date(article.publishedAt).toLocaleDateString(locale)}
                    {' · '}
                    <a
                      href={article.licenseUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline"
                    >
                      {t('feedSource', { source: article.source, license: article.license })}
                    </a>
                  </p>
                </div>
                <Button
                  size="sm"
                  variant={nativePhone ? 'ghost' : 'default'}
                  className={nativePhone ? 'native-free-book-add min-h-11 min-w-11 p-0' : undefined}
                  disabled={adding !== null}
                  onClick={() => {
                    if (nativePhone) void haptic();
                    void addArticle(article);
                  }}
                  data-testid={`reading-feed-add-${article.id}`}
                >
                  <span
                    className={
                      nativePhone
                        ? 'inline-flex h-8 items-center rounded-full bg-[var(--primary-soft)] px-4 text-xs font-semibold text-primary'
                        : 'contents'
                    }
                  >
                    {adding === article.id ? t('feedAdding') : t('feedAdd')}
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
