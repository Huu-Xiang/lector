'use client';

import { useEffect, useRef, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { Search, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import OfflineImage from '@/components/OfflineImage';
import CollectionCover from '@/components/CollectionCover';
import BookReviewLink from '@/components/BookReviewLink';
import {
  QUERY_SCOPES,
  addLibraryBook,
  addReadingFeedArticle,
  getReadingFeedCached,
  getSettingCached,
  peekReadingFeed,
  type LibraryBook,
  type ReadingFeedArticle,
} from '@/lib/data-layer';
import { cachedCatalog, loadCatalog } from '@/lib/catalog-cache';
import { useArticleDescriptions } from '@/lib/article-descriptions';
import { knownDescriptions } from '@/lib/description-cache';
import { displayLanguage, translationFor } from '@/lib/display-language';
import { nativeLanguageFromLocale } from '@/lib/languages';
import { useActiveLanguage } from '@/utils/hooks';
import { useQueryRefresh } from '@/lib/use-query-refresh';
import { useTabScroll } from '@/lib/tab-scroll';
import { haptic, onNativeRefresh, useIsNativeApp } from '@/lib/native-app';
import { useShowDescriptions } from '@/lib/show-descriptions';
import { readingMinutes } from '@/lib/reading-time';
import { CEFR_LEVELS } from '@/lib/reading-level';
import { LIBRARY_CATEGORIES, matchesFilters, type LibraryCategory } from '@/lib/library-filter';
import { languageDisplayName } from '@/lib/language-names';
import { trackProductEvent } from '@/lib/product-analytics';
import {
  ARTICLE_PAGE_SIZE,
  articlePageCount,
  FEED_TOPICS,
  hasReadingFeed,
  matchesArticle,
  mergeFeed,
  type FeedTopic,
} from '../feed';
import styles from './discover.module.css';

type Selection =
  | { kind: 'book'; item: LibraryBook }
  | { kind: 'article'; item: ReadingFeedArticle };
type FeedGroups = Partial<Record<FeedTopic, ReadingFeedArticle[]>>;

export default function DiscoverContent() {
  const language = useActiveLanguage();
  return <DiscoverLanguageContent key={language.code} />;
}

function DiscoverLanguageContent() {
  const t = useTranslations('library.freeBooks');
  const td = useTranslations('library.discover');
  const tl = useTranslations('readingLevel');
  const common = useTranslations('library.common');
  const locale = useLocale();
  const format = useFormatter();
  const language = useActiveLanguage();
  const nativeApp = useIsNativeApp();
  const [showDescriptions] = useShowDescriptions();
  const [section, setSection] = useState<'books' | 'articles'>('books');
  const [query, setQuery] = useState('');
  const [level, setLevel] = useState('all');
  const [category, setCategory] = useState<LibraryCategory | 'all'>('all');
  const [topic, setTopic] = useState<FeedTopic | 'all'>('all');
  const [native, setNative] = useState(locale);
  const [books, setBooks] = useState(() => cachedCatalog(language.code));
  const [groups, setGroups] = useState<FeedGroups>(() =>
    Object.fromEntries(
      FEED_TOPICS.flatMap((id) => {
        const cached = peekReadingFeed(language.code, id);
        return cached ? [[id, cached]] : [];
      }),
    ),
  );
  const [bookFailed, setBookFailed] = useState(false);
  const [feedFailed, setFeedFailed] = useState(false);
  const [feedLoading, setFeedLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [profileRefresh, setProfileRefresh] = useState(0);
  const [selected, setSelected] = useState<Selection | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const addingRef = useRef(false);
  const [addedArticles, setAddedArticles] = useState<Set<string>>(() => new Set());
  const feedAvailable = hasReadingFeed(language.code);
  const feed = mergeFeed(topic === 'all' ? Object.values(groups) : [groups[topic] ?? []]);
  const scope = JSON.stringify([language.code, level, topic, query, section]);
  const [page, setPage] = useState({ scope, count: ARTICLE_PAGE_SIZE });
  const visibleCount = articlePageCount(page, scope);
  if (page.scope !== scope) setPage({ scope, count: ARTICLE_PAGE_SIZE });
  const cachedDescriptions =
    native === language.code
      ? {}
      : knownDescriptions(
          native,
          feed.map((article) => article.id),
        );
  const filteredArticles = feed.filter((article) =>
    matchesArticle(article, cachedDescriptions[article.id], query, level),
  );
  const visibleArticles = section === 'articles' ? filteredArticles.slice(0, visibleCount) : [];
  const described = useArticleDescriptions(
    visibleArticles.map((article) => article.id),
    native,
    language.code,
  );
  useTabScroll(books !== null || bookFailed);
  useQueryRefresh([QUERY_SCOPES.catalog, QUERY_SCOPES.collections, QUERY_SCOPES.feed], () =>
    setRefresh((n) => n + 1),
  );
  useQueryRefresh([QUERY_SCOPES.settings], () => setProfileRefresh((n) => n + 1));

  useEffect(() => {
    if (!nativeApp) return;
    return onNativeRefresh(() => {
      setRefresh((n) => n + 1);
      setProfileRefresh((n) => n + 1);
    });
  }, [nativeApp]);

  useEffect(() => {
    let cancelled = false;
    getSettingCached<string>('nativeLanguage')
      .then((own) => {
        if (!cancelled)
          setNative(displayLanguage(own || nativeLanguageFromLocale(navigator.language), locale));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [locale, profileRefresh]);

  useEffect(() => {
    let cancelled = false;
    setBookFailed(false);
    loadCatalog(language.code)
      .then((list) => {
        if (!cancelled) setBooks(list);
      })
      .catch(() => {
        if (!cancelled) setBookFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [language.code, refresh]);

  useEffect(() => {
    if (section !== 'articles' || !feedAvailable) return;
    let cancelled = false;
    setFeedLoading(true);
    setFeedFailed(false);
    Promise.allSettled(FEED_TOPICS.map((id) => getReadingFeedCached(language.code, id))).then(
      (results) => {
        if (cancelled) return;
        setGroups((previous) => {
          const next = { ...previous };
          results.forEach((result, index) => {
            if (result.status === 'fulfilled') next[FEED_TOPICS[index]] = result.value;
          });
          return next;
        });
        setFeedFailed(results.some((result) => result.status === 'rejected'));
        setFeedLoading(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [language.code, section, feedAvailable, refresh]);

  function reset() {
    setQuery('');
    setLevel('all');
    setCategory('all');
    setTopic('all');
  }
  const titleFor = (book: LibraryBook) => translationFor(book.titles, native) || book.title;
  const articleTitle = (article: ReadingFeedArticle) =>
    described[article.id]?.title ?? article.title;
  const minutes = (wordCount: number) =>
    t('readingMinutes', { minutes: readingMinutes(wordCount, language.code) });

  async function add(selection: Selection) {
    if (addingRef.current) return;
    addingRef.current = true;
    const id = selection.kind === 'book' ? selection.item.slug : selection.item.id;
    setAdding(id);
    try {
      if (selection.kind === 'book') {
        await addLibraryBook(language.code, selection.item.slug);
        setBooks(
          (list) =>
            list?.map((book) => (book.slug === id ? { ...book, added: true } : book)) ?? null,
        );
        trackProductEvent({
          event: 'content_selected',
          language: language.code,
          feature: 'library',
          publicBook: `${language.code}/${id}`,
        });
      } else {
        await addReadingFeedArticle(id);
        setAddedArticles((previous) => new Set([...previous, id]));
        trackProductEvent({ event: 'content_selected', language: language.code, feature: 'feed' });
      }
      toast.success(
        t(selection.kind === 'book' ? 'added' : 'feedAdded', {
          title:
            selection.kind === 'book' ? titleFor(selection.item) : articleTitle(selection.item),
        }),
      );
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : t(selection.kind === 'book' ? 'errAdd' : 'feedErrAdd'),
      );
    } finally {
      addingRef.current = false;
      setAdding(null);
    }
  }

  const filteredBooks = (books ?? []).filter((book) =>
    matchesFilters(book, { query, level, category }),
  );
  const categories = LIBRARY_CATEGORIES.filter((id) => books?.some((book) => book.category === id));
  const isBooks = section === 'books';
  const failed = isBooks ? bookFailed : feedFailed;
  const loading = isBooks ? books === null && !bookFailed : feedLoading && feed.length === 0;
  const empty = isBooks ? filteredBooks.length === 0 : filteredArticles.length === 0;
  const hasFilters = !!query || level !== 'all' || category !== 'all' || topic !== 'all';
  const selectedBook =
    selected?.kind === 'book'
      ? (books?.find((book) => book.slug === selected.item.slug) ?? selected.item)
      : null;
  const alreadyAdded =
    selectedBook?.added || (selected?.kind === 'article' && addedArticles.has(selected.item.id));

  return (
    <div className={styles.content}>
      <nav className={styles.switcher} aria-label={td('title')}>
        {(['books', ...(feedAvailable ? (['articles'] as const) : [])] as const).map((id) => (
          <Button
            key={id}
            variant="ghost"
            aria-pressed={section === id}
            className={styles.tab}
            data-testid={`discover-tab-${id}`}
            onClick={() => {
              if (nativeApp) void haptic();
              setSection(id);
              reset();
            }}
          >
            {id === 'books' ? t('tab.books') : td('daily')}
          </Button>
        ))}
      </nav>
      <div className={styles.searchRow}>
        <div className={styles.search}>
          <Search size={16} aria-hidden />
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={isBooks ? t('search') : td('articleSearch')}
            aria-label={isBooks ? t('search') : td('articleSearch')}
            data-testid="free-books-search"
            className={`${styles.searchInput} border-0 bg-transparent shadow-none dark:bg-transparent`}
          />
        </div>
        <Select
          value={level}
          onChange={(event) => setLevel(event.target.value)}
          aria-label={tl('all')}
          data-testid="discover-level"
          wrapperClassName={styles.level}
          className={styles.levelInput}
        >
          <option value="all">{tl('all')}</option>
          {CEFR_LEVELS.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </Select>
      </div>
      <nav className={styles.filters} aria-label={t('categoryFilter')}>
        {(isBooks
          ? ['all', ...categories]
          : ['all', ...FEED_TOPICS.filter((id) => (groups[id]?.length ?? 0) > 0 || topic === id)]
        ).map((id) => (
          <Button
            key={id}
            variant="ghost"
            className={styles.filter}
            aria-pressed={(isBooks ? category : topic) === id}
            data-testid={isBooks ? `free-books-category-${id}` : `discover-topic-${id}`}
            onClick={() =>
              isBooks
                ? setCategory(id as LibraryCategory | 'all')
                : setTopic(id as FeedTopic | 'all')
            }
          >
            {id === 'all' ? t('categoryAll') : isBooks ? t(`categories.${id}`) : t(`tab.${id}`)}
          </Button>
        ))}
      </nav>
      <div
        data-testid={isBooks ? 'free-books-list' : 'reading-feed-list'}
        aria-live="polite"
        aria-busy={loading}
      >
        {failed && (
          <div role="alert" className="mb-3 text-sm text-destructive">
            {t(isBooks ? 'errLoad' : 'feedErrLoad')}
            <Button variant="ghost" onClick={() => setRefresh((n) => n + 1)}>
              {common('tryAgain')}
            </Button>
          </div>
        )}
        {loading && (
          <p className="py-6 text-sm text-muted-foreground">
            {t(isBooks ? 'loading' : 'feedLoading')}
          </p>
        )}
        {!loading && !failed && empty && (
          <div
            className="py-8 text-sm text-muted-foreground"
            data-testid={isBooks ? 'free-books-no-match' : 'reading-feed-empty'}
          >
            <p>
              {hasFilters
                ? td('noMatches')
                : isBooks
                  ? t('none', {
                      language: languageDisplayName(language.code, locale, language.name),
                    })
                  : t('feedNone')}
            </p>
            {hasFilters && (
              <Button variant="ghost" onClick={reset}>
                {td('clearFilters')}
              </Button>
            )}
          </div>
        )}
        <Dialog
          open={selected !== null}
          onOpenChange={(open) => {
            if (!open) setSelected(null);
          }}
        >
          {isBooks ? (
            <ul className={styles.bookGrid}>
              {filteredBooks.map((book) => (
                <li key={book.slug} className={styles.book} data-testid={`free-book-${book.slug}`}>
                  <DialogTrigger
                    render={<button type="button" className={styles.bookButton} />}
                    onClick={() => setSelected({ kind: 'book', item: book })}
                  >
                    <span className={styles.cover}>
                      {book.cover ? (
                        <OfflineImage
                          src={book.cover.url}
                          alt=""
                          width={140}
                          height={187}
                          sizes="140px"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <CollectionCover seed={book.slug} title={book.title} author={book.author} />
                      )}
                    </span>
                    <span className={styles.bookTitle}>{titleFor(book)}</span>
                    <span className={styles.bookMeta}>
                      {book.level} · {t('feedSize', { words: format.number(book.wordCount) })}
                    </span>
                  </DialogTrigger>
                </li>
              ))}
            </ul>
          ) : (
            <ul className={styles.articles}>
              {visibleArticles.map((article) => (
                <li key={article.id} data-testid={`reading-feed-article-${article.id}`}>
                  <DialogTrigger
                    render={<button type="button" className={styles.article} />}
                    onClick={() => setSelected({ kind: 'article', item: article })}
                  >
                    <span className={styles.articleCopy}>
                      <span className={styles.articleTitle}>{articleTitle(article)}</span>
                      {showDescriptions && described[article.id]?.summary && (
                        <span className={styles.summary}>{described[article.id].summary}</span>
                      )}
                      <span className={styles.articleMeta}>
                        {article.source} · {minutes(article.wordCount)} · {article.level}
                      </span>
                    </span>
                  </DialogTrigger>
                </li>
              ))}
            </ul>
          )}
          <DialogContent
            className="max-h-[80dvh] max-w-lg overflow-y-auto p-6"
            style={{ background: 'var(--card)' }}
          >
            {selected && (
              <>
                <div className="mb-4 flex items-start justify-between gap-4">
                  <DialogTitle>
                    {selected.kind === 'book'
                      ? titleFor(selected.item)
                      : articleTitle(selected.item)}
                  </DialogTitle>
                  <DialogClose
                    aria-label={t('close')}
                    className={buttonVariants({ variant: 'ghost', size: 'icon' })}
                  >
                    <X aria-hidden />
                  </DialogClose>
                </div>
                {selected.kind === 'book' ? (
                  <div className="space-y-3 text-sm">
                    <p>
                      {selected.item.title} · {selected.item.author}
                    </p>
                    <p>{translationFor(selected.item.blurbs, native)}</p>
                    <p className="text-muted-foreground">
                      {selected.item.level} ·{' '}
                      {t('size', {
                        words: format.number(selected.item.wordCount),
                        lessons: format.number(selected.item.lessonCount),
                      })}{' '}
                      · {minutes(selected.item.wordCount)}
                    </p>
                    <p className="flex flex-wrap gap-2">
                      <BookReviewLink
                        native={native}
                        title={selected.item.title}
                        author={selected.item.author}
                        nativeTitle={titleFor(selected.item)}
                      />
                      <a
                        className="underline"
                        href={selected.item.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {selected.item.sourceName}
                      </a>{' '}
                      · {selected.item.license}
                    </p>
                    {selected.item.cover?.credit && (
                      <p className="text-xs text-muted-foreground">{selected.item.cover.credit}</p>
                    )}
                  </div>
                ) : (
                  <div className="space-y-3 text-sm">
                    <p>{selected.item.title}</p>
                    {showDescriptions && described[selected.item.id]?.summary && (
                      <p>{described[selected.item.id].summary}</p>
                    )}
                    {selected.item.author && <p>{selected.item.author}</p>}
                    <p className="text-muted-foreground">
                      {selected.item.level} ·{' '}
                      {t('feedSize', { words: format.number(selected.item.wordCount) })} ·{' '}
                      {minutes(selected.item.wordCount)} ·{' '}
                      {format.dateTime(new Date(selected.item.publishedAt))}
                    </p>
                    <p>
                      <a
                        className="underline"
                        href={selected.item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {selected.item.source}
                      </a>{' '}
                      ·{' '}
                      <a
                        className="underline"
                        href={selected.item.licenseUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {selected.item.license}
                      </a>
                    </p>
                  </div>
                )}
                <Button
                  className="mt-6"
                  disabled={!!alreadyAdded || adding !== null}
                  onClick={() => void add(selected)}
                  data-testid={
                    selected.kind === 'book'
                      ? `free-book-add-${selected.item.slug}`
                      : `reading-feed-add-${selected.item.id}`
                  }
                >
                  {alreadyAdded ? t('addedLabel') : adding !== null ? t('adding') : t('add')}
                </Button>
              </>
            )}
          </DialogContent>
        </Dialog>
        {!isBooks && filteredArticles.length > visibleArticles.length && (
          <Button
            variant="outline"
            className="my-4"
            data-testid="discover-load-more"
            onClick={() => setPage({ scope, count: visibleCount + ARTICLE_PAGE_SIZE })}
          >
            {td('loadMore', { count: filteredArticles.length - visibleArticles.length })}
          </Button>
        )}
      </div>
    </div>
  );
}
