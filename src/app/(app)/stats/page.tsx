'use client';

import { useIsNativeApp } from '@/lib/native-app';
import { useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { BarChart3, Book, BookOpen, CheckCircle, Compass, Flame } from 'lucide-react';
import { AppLink as Link } from '@/lib/app-navigation';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import {
  getAllDailyStats,
  getAppWideActivity,
  getClozeTotals,
  getAllVocab,
  getCollectionCounts,
  getFluencyStats,
  getReadingStats,
  getStreak,
  getSetting,
  getSettingCached,
  peekAllDailyStats,
  peekAllVocab,
  peekAppWideActivity,
  peekClozeTotals,
  peekCollectionCounts,
  peekFluencyStats,
  peekReadingStats,
  peekSettingCached,
  peekStreak,
  QUERY_SCOPES,
  syncAnkiReviews,
} from '@/lib/data-layer';
import { buildWeek, renderWeeklyRecapShareCard, shareOrDownloadCard } from '@/lib/share-card';
import { useQueryRefresh } from '@/lib/use-query-refresh';
import { useTabScroll } from '@/lib/tab-scroll';
import { lectorMode } from '@/lib/api-base';
import { dateStringInTimeZone, isValidTimeZone } from '@/lib/dates';
import { compositeActivityCount, deriveVocabGrowth, sliceSeriesByDays } from '@/lib/stats-derive';
import ActivityHeatmap from '@/components/ActivityHeatmap';
import PageHeader from '@/components/PageHeader';
import CompactDisclosure from '@/components/CompactDisclosure';
import { Button } from '@/components/ui/button';
import { WeeklyLeaderboardCard, WeeklyLeaderboardView } from '@/components/WeeklyLeaderboard';

const AnkiReviewsChart = dynamic(() => import('@/components/AnkiReviewsChart'), { ssr: false });
const VocabGrowthChart = dynamic(() => import('@/components/VocabGrowthChart'), { ssr: false });
const DomainFluencyRadar = dynamic(() => import('@/components/DomainFluencyRadar'), { ssr: false });
import {
  ClozeStats,
  FluencyBadge,
  RangeSelector,
  SentenceMastery,
  StatCard,
  StatsSkeleton,
  WordStateBreakdown,
} from './components';
import { StatsData } from './types';

type StatsInputs = {
  collectionCounts: Awaited<ReturnType<typeof getCollectionCounts>>;
  fluency: Awaited<ReturnType<typeof getFluencyStats>>;
  reading: Awaited<ReturnType<typeof getReadingStats>>;
  streakData: Awaited<ReturnType<typeof getStreak>>;
  tzSetting: string | undefined;
  dailyStats: Awaited<ReturnType<typeof getAllDailyStats>>;
  allVocab: Awaited<ReturnType<typeof getAllVocab>>;
  appWideActivity: Awaited<ReturnType<typeof getAppWideActivity>>;
  totalClozeCorrect: number;
};

function buildStats({
  collectionCounts,
  fluency,
  reading,
  streakData,
  tzSetting,
  dailyStats,
  allVocab,
  appWideActivity,
  totalClozeCorrect,
}: StatsInputs): StatsData {
  // "Today" is a calendar date in the configured time zone (falling back
  // to this device's zone), not UTC — otherwise the window misses today's
  // row before 10:00 AEST (issue #108).
  const timeZone =
    tzSetting && isValidTimeZone(tzSetting)
      ? tzSetting
      : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const endDate = dateStringInTimeZone(new Date(), timeZone);

  const last365 = sliceSeriesByDays(dailyStats, 365, endDate);
  const activityLast365 = sliceSeriesByDays(appWideActivity, 365, endDate);

  const totalClozeAttempts = last365.reduce((sum, d) => sum + d.clozePracticed, 0);
  const totalPoints = last365.reduce((sum, d) => sum + d.points, 0);

  // Unified server-side streaks (issue #108) — one definition app-wide.
  const currentStreak = streakData.streak;
  const longestStreak = streakData.longest;

  // Activity heatmap: composite study activity (lookups + cloze reviews +
  // reading minutes + Anki) over the APP-WIDE series, so the heatmap
  // agrees with the equally app-wide streak — a day studied only in
  // another language must not render as an empty cell (#238). All other
  // panels stay language-scoped. Limited to the last year it renders.
  const activityData = activityLast365.map((d) => ({
    date: d.date,
    count: compositeActivityCount(d),
    // Per-type breakdown so the heatmap tooltip can show what made up the day.
    parts: {
      dictionaryLookups: d.dictionaryLookups || 0,
      clozePracticed: d.clozePracticed || 0,
      minutesRead: d.minutesRead || 0,
      ankiReviews: d.ankiReviews || 0,
    },
  }));

  // Keep daily stats in date order for the Anki series below.
  const sortedDailyStats = [...dailyStats].sort(
    (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime(),
  );

  // Vocabulary growth over time, reconstructed from the per-word dated
  // vocab log (createdAt / stateUpdatedAt) rather than the dailyStats
  // deltas. Those deltas are only written by the reader UI, so word
  // level-ups, practice, and imports never registered — the old
  // cumulative-from-deltas curve sat flat at ~0 and a final-point pin to
  // the live total then dumped every learning word onto today. The
  // endpoint is still reconciled to the live fluency counts so the chart
  // agrees with the cards; any dateless excess becomes a starting
  // baseline rather than a spike. See deriveVocabGrowth.
  const vocabGrowth = deriveVocabGrowth(allVocab, timeZone, {
    liveTotals: {
      known: fluency.totalKnownWords,
      learning: fluency.totalLearning,
      new: fluency.totalNew,
    },
    endDate,
  });

  // Anki reviews/day: chart the last 90 days, but decide the
  // connected-vs-preview state from full history so a previously-synced
  // user keeps their chart even after a quiet spell.
  const ankiHasData = sortedDailyStats.some((d) => (d.ankiReviews ?? 0) > 0);
  const ankiReviews = sliceSeriesByDays(
    sortedDailyStats.map((d) => ({ date: d.date, reviews: d.ankiReviews ?? 0 })),
    90,
    endDate,
  );

  return {
    totalKnown: fluency.totalKnownWords,
    totalLearning: fluency.totalLearning,
    byState: fluency.byState,
    currentStreak,
    longestStreak,
    totalClozeAttempts,
    totalClozeCorrect,
    totalPoints,
    reading,
    dailyStats,
    vocabGrowth,
    activityData,
    ankiReviews,
    ankiHasData,
    collectionCounts,
    fluency,
    endDate,
  };
}

function rememberedStats(): StatsData | null {
  const collectionCounts = peekCollectionCounts();
  const fluency = peekFluencyStats();
  const reading = peekReadingStats();
  const streakData = peekStreak();
  const dailyStats = peekAllDailyStats();
  const allVocab = peekAllVocab();
  const appWideActivity = peekAppWideActivity();
  const totals = peekClozeTotals();
  if (
    !collectionCounts ||
    !fluency ||
    !reading ||
    !streakData ||
    !dailyStats ||
    !allVocab ||
    !appWideActivity ||
    !totals
  ) {
    return null;
  }
  return buildStats({
    collectionCounts,
    fluency,
    reading,
    streakData,
    tzSetting: peekSettingCached<string>('timezone'),
    dailyStats,
    allVocab,
    appWideActivity,
    totalClozeCorrect: totals.timesCorrect,
  });
}

export default function StatsPage() {
  const t = useTranslations('stats');
  const shareT = useTranslations('stats.shareCard');
  const locale = useLocale();
  const [shareState, setShareState] = useState<'idle' | 'busy' | 'saved' | 'error'>('idle');
  const nativeApp = useIsNativeApp();
  const format = useFormatter();
  const [view, setView] = useState<'leaderboard' | 'personal'>('leaderboard');
  const [stats, setStats] = useState<StatsData | null>(rememberedStats);
  const [loading, setLoading] = useState(() => stats === null);
  useTabScroll(!loading);
  const [reloads, setReloads] = useState(0);
  useQueryRefresh(
    [
      QUERY_SCOPES.cloze,
      QUERY_SCOPES.fluencyStats,
      QUERY_SCOPES.readingStats,
      QUERY_SCOPES.dailyStats,
      QUERY_SCOPES.vocab,
    ],
    () => setReloads((n) => n + 1),
  );
  // Time window for the vocabulary-growth chart. Defaults to one year.
  const [range, setRange] = useState<number | null>(365);

  useEffect(() => {
    async function loadStats() {
      try {
        // Best-effort: pull Anki's review history into dailyStats first, so the
        // streak and activity heatmap below include today's Anki study. No-ops
        // when Anki isn't running (see /api/anki/sync-reviews). AnkiConnect
        // transport only (#241): the endpoint reaches AnkiConnect from the
        // SERVER — pointless in cloud and on the addon transport, where the
        // addon pushes the same per-day counts via POST /api/anki/reviews.
        // (Read the setting inline rather than via useAnkiTransport: this
        // effect must run exactly once, and sync must finish before the
        // dailyStats fetch below or the heatmap misses today's reviews.)
        if (lectorMode() !== 'cloud') {
          const transport = await getSetting<string>('ankiTransport').catch(() => null);
          if (transport !== 'addon') {
            await syncAnkiReviews().catch(() => {});
          }
        }

        const [
          collectionCounts,
          fluency,
          reading,
          streakData,
          tzSetting,
          dailyStats,
          allVocab,
          appWideActivity,
          { timesCorrect: totalClozeCorrect },
        ] = await Promise.all([
          getCollectionCounts(),
          getFluencyStats(),
          getReadingStats(),
          getStreak(),
          getSettingCached<string>('timezone'),
          getAllDailyStats(),
          getAllVocab(),
          getAppWideActivity(),
          getClozeTotals(),
        ]);

        setStats(
          buildStats({
            collectionCounts,
            fluency,
            reading,
            streakData,
            tzSetting,
            dailyStats,
            allVocab,
            appWideActivity,
            totalClozeCorrect,
          }),
        );
      } catch (error) {
        console.error('Failed to load stats:', error);
      } finally {
        setLoading(false);
      }
    }

    loadStats();
  }, [reloads]);

  // Window the cumulative growth series for display. Cumulative values are kept
  // intact — only the x-window narrows.
  const displayedVocabGrowth = useMemo(
    () => (stats ? sliceSeriesByDays(stats.vocabGrowth, range, stats.endDate) : []),
    [stats, range],
  );

  return (
    <main className="native-compact-page mx-auto w-full max-w-7xl px-4 py-8 sm:px-6">
      <PageHeader title={t('title')}>
        <div className="flex flex-wrap items-center gap-4">
          <p
            className={
              nativeApp ? 'text-xs text-muted-foreground' : 'text-sm text-muted-foreground'
            }
          >
            {format.dateTime(new Date(), {
              weekday: nativeApp ? undefined : 'long',
              year: nativeApp ? undefined : 'numeric',
              month: nativeApp ? 'short' : 'long',
              day: 'numeric',
            })}
          </p>
          {stats &&
            (() => {
              const days = buildWeek(stats.dailyStats, stats.endDate);
              if (!days.some((day) => day.minutes > 0 || day.words > 0)) return null;
              return (
                <>
                  <Button
                    variant="outline"
                    disabled={shareState === 'busy'}
                    data-testid="stats-share-recap-btn"
                    onClick={async () => {
                      setShareState('busy');
                      try {
                        const blob = await renderWeeklyRecapShareCard({
                          locale,
                          days,
                          streak: stats.currentStreak,
                          labels: {
                            eyebrow: shareT('weekEyebrow'),
                            subtitle: shareT('minutes'),
                            chart: shareT('streak', { count: '{count}' }),
                            book: shareT('words', { count: '{count}' }),
                            tagline: shareT('tagline'),
                          },
                        });
                        const result = await shareOrDownloadCard(
                          blob,
                          'readfox-week.png',
                          shareT('statsButton'),
                        );
                        setShareState(result === 'downloaded' ? 'saved' : 'idle');
                      } catch {
                        setShareState('error');
                      }
                    }}
                  >
                    {shareT('statsButton')}
                  </Button>
                  <span aria-live="polite" className="text-sm">
                    {shareState === 'saved'
                      ? shareT('saved')
                      : shareState === 'error'
                        ? shareT('error')
                        : ''}
                  </span>
                </>
              );
            })()}
          {!nativeApp && (
            <div
              className="inline-flex self-start rounded-xl bg-secondary p-1"
              role="group"
              aria-label={t('title')}
            >
              <Button
                size="sm"
                variant="ghost"
                aria-pressed={view === 'leaderboard'}
                onClick={() => setView('leaderboard')}
                className={
                  view === 'leaderboard'
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground'
                }
              >
                {t('leaderboard.leaderboardTab')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-pressed={view === 'personal'}
                onClick={() => setView('personal')}
                className={
                  view === 'personal'
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground'
                }
              >
                {t('leaderboard.personalTab')}
              </Button>
            </div>
          )}
        </div>
      </PageHeader>
      {nativeApp && <WeeklyLeaderboardCard />}
      {!nativeApp && view === 'leaderboard' ? (
        <WeeklyLeaderboardView />
      ) : loading ? (
        <StatsSkeleton />
      ) : !stats ? (
        <div className="py-12 text-center">
          <p className="mb-4 text-destructive">{t('loadFailed')}</p>
          <Link href="/" className="text-primary hover:underline">
            {t('returnHome')}
          </Link>
        </div>
      ) : (
        <>
          {!nativeApp && (
            <>
              <FluencyBadge fluency={stats.fluency} />
              <DomainFluencyRadar
                byDomain={stats.fluency.byDomain}
                pending={stats.fluency.pending}
              />
            </>
          )}

          {/* Top stat cards */}
          <div
            data-testid="stats-top-cards"
            className={
              nativeApp
                ? 'panel mb-3 grid grid-cols-2 overflow-hidden rounded-2xl [&>*]:border-border [&>*:nth-child(-n+2)]:border-b [&>*:nth-child(odd)]:border-e'
                : 'mb-8 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4'
            }
          >
            <StatCard
              compact={nativeApp}
              label={t('cards.wordsKnown')}
              value={stats.totalKnown}
              color="green"
              icon={<CheckCircle size="24" />}
            />
            <StatCard
              compact={nativeApp}
              label={t('cards.learning')}
              value={stats.totalLearning}
              sublabel={t('cards.learningSub')}
              color="yellow"
              icon={<Book size="24" />}
            />
            <StatCard
              compact={nativeApp}
              label={t('cards.wordsRead')}
              value={stats.reading.wordsRead}
              sublabel={t('cards.wordsReadSub')}
              color="blue"
              icon={<BookOpen size="24" />}
            />
            <StatCard
              compact={nativeApp}
              label={t('cards.currentStreak')}
              value={t('cards.days', { count: stats.currentStreak })}
              sublabel={t('cards.longest', { count: stats.longestStreak })}
              color="orange"
              icon={<Flame size="24" />}
            />
          </div>

          {/* Vocabulary Growth Chart */}
          <div className={nativeApp ? 'mb-3' : 'mb-8'}>
            <VocabGrowthChart
              data={displayedVocabGrowth}
              compact={nativeApp}
              height={nativeApp ? 155 : undefined}
              totals={{
                known: stats.totalKnown,
                learning: stats.totalLearning,
                total: stats.totalKnown + stats.totalLearning + stats.fluency.totalNew,
              }}
              controls={<RangeSelector value={range} onChange={setRange} compact={nativeApp} />}
            />
          </div>

          {nativeApp ? (
            <div
              className="overflow-hidden rounded-2xl border border-border/60 bg-card sm:divide-y sm:divide-border sm:rounded-xl sm:border-border [&>details]:relative [&>details+details]:before:pointer-events-none [&>details+details]:before:absolute [&>details+details]:before:top-0 [&>details+details]:before:right-0 [&>details+details]:before:left-14 [&>details+details]:before:border-t [&>details+details]:before:border-border/60 sm:[&>details+details]:before:hidden"
              data-testid="iphone-stats-details"
            >
              <CompactDisclosure
                name="stats-groups"
                defer
                title={t('heatmap.title')}
                icon={Flame}
                iconClassName="bg-orange-500/12 text-orange-600 dark:text-orange-400 sm:hidden"
              >
                <ActivityHeatmap
                  data={stats.activityData}
                  unit="actions"
                  endDate={stats.endDate}
                  compact
                />
              </CompactDisclosure>
              <CompactDisclosure
                name="stats-groups"
                defer
                title={t('radar.title')}
                icon={Compass}
                iconClassName="bg-indigo-500/12 text-indigo-600 dark:text-indigo-400 sm:hidden"
              >
                <DomainFluencyRadar
                  byDomain={stats.fluency.byDomain}
                  pending={stats.fluency.pending}
                  compact
                />
              </CompactDisclosure>
              <CompactDisclosure
                name="stats-groups"
                defer
                title={t('details')}
                icon={BarChart3}
                iconClassName="bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 sm:hidden"
              >
                <FluencyBadge fluency={stats.fluency} />
                <WordStateBreakdown byState={stats.byState} />
                <ClozeStats
                  attempts={stats.totalClozeAttempts}
                  correct={stats.totalClozeCorrect}
                  points={stats.totalPoints}
                />
                <SentenceMastery collectionCounts={stats.collectionCounts} />
                <AnkiReviewsChart data={stats.ankiReviews} hasData={stats.ankiHasData} />
              </CompactDisclosure>
            </div>
          ) : (
            <>
              {/* Activity Heatmap */}
              <div className="mb-8">
                <ActivityHeatmap data={stats.activityData} unit="actions" endDate={stats.endDate} />
              </div>

              {/* Anki Reviews */}
              <div className="mb-8">
                <AnkiReviewsChart data={stats.ankiReviews} hasData={stats.ankiHasData} />
              </div>

              {/* Detailed breakdowns */}
              <div className="mb-8 grid grid-cols-1 gap-6 md:grid-cols-2">
                <WordStateBreakdown byState={stats.byState} />
                <ClozeStats
                  attempts={stats.totalClozeAttempts}
                  correct={stats.totalClozeCorrect}
                  points={stats.totalPoints}
                />
              </div>

              {/* Sentence Mastery */}
              <SentenceMastery collectionCounts={stats.collectionCounts} />
            </>
          )}
        </>
      )}
    </main>
  );
}
