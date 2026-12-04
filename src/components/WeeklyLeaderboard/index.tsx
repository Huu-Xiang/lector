'use client';

import { useEffect, useId, useState } from 'react';
import { ChevronDown, ChevronUp, Trophy } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { AppLink as Link } from '@/lib/app-navigation';
import { Button, buttonVariants } from '@/components/ui/button';
import { getWeeklyLeaderboard, updateProfile, type WeeklyLeaderboard } from '@/lib/leaderboard';

export function LeaderboardContent({
  data,
  compact = false,
  busy = false,
  error,
  onVisibilityChange,
}: {
  data: WeeklyLeaderboard;
  compact?: boolean;
  busy?: boolean;
  error?: string;
  onVisibilityChange: (visible: boolean) => void;
}) {
  const t = useTranslations('stats.leaderboard');
  const [expanded, setExpanded] = useState(!compact);
  const [showTop, setShowTop] = useState(false);
  const listId = useId();
  const me = data.me;
  const hasNeighbors = Boolean(me && data.neighbors.length > 0);
  const showingTop = showTop || !hasNeighbors;
  const rows = showingTop ? data.top : data.neighbors;

  if (!data.visible) {
    return (
      <section
        className="panel mb-3 flex flex-wrap items-center justify-between gap-3 p-4"
        data-testid="weekly-leaderboard-hidden"
      >
        <p className="text-sm text-muted-foreground">{t('hidden')}</p>
        <Button
          className="min-h-11"
          size="sm"
          disabled={busy}
          onClick={() => onVisibilityChange(true)}
        >
          {t(compact ? 'reenable' : 'enable')}
        </Button>
        {error && (
          <p role="alert" className="w-full text-sm text-destructive">
            {error}
          </p>
        )}
      </section>
    );
  }

  return (
    <section
      className={compact ? 'panel mb-3 overflow-hidden rounded-2xl' : 'space-y-6'}
      data-testid="weekly-leaderboard"
    >
      <div className={compact ? 'p-4' : 'panel p-6'}>
        <div className="flex items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <span className="rounded-lg bg-[var(--gold-soft)] p-2 text-[var(--gold-strong)]">
              <Trophy className="size-4" aria-hidden />
            </span>
            {t('title')}
          </h2>
          {compact && (
            <Button
              className="min-h-11"
              variant="ghost"
              size="sm"
              aria-expanded={expanded}
              aria-controls={listId}
              onClick={() => setExpanded(!expanded)}
            >
              {t(expanded ? 'collapse' : 'expand')}
              {expanded ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
            </Button>
          )}
        </div>
        {me ? (
          <div className="mt-3" data-testid="leaderboard-rank">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <strong className={compact ? 'text-xl text-primary' : 'text-3xl text-primary'}>
                {t('rank', { rank: me.rank })}
              </strong>
              <span className="text-xs text-muted-foreground">
                {t('participants', { count: data.totalParticipants })}
              </span>
              <span className="rounded-lg bg-[var(--primary-soft)] px-2 py-1 text-xs font-semibold text-[var(--primary-text)]">
                {t('topPercent', { percent: me.topPercent })}
              </span>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
              {t('minutesRead', { minutes: me.minutesRead })}
              {me.nextRank !== null && (
                <> · {t('nextRank', { minutes: me.minutesToNextRank, rank: me.nextRank })}</>
              )}
            </p>
          </div>
        ) : (
          <div className="mt-3 space-y-2" data-testid="leaderboard-unranked">
            <h3 className="text-sm font-semibold text-foreground">{t('unranked')}</h3>
            <p className="text-sm leading-relaxed text-muted-foreground">{t('unrankedHint')}</p>
            <Link
              href="/"
              className={buttonVariants({ variant: 'outline', className: 'min-h-11' })}
            >
              {t('goToLibrary')}
            </Link>
          </div>
        )}
        {!compact && (
          <p className="mt-3 text-xs text-muted-foreground">
            {t('resets')} · {t('privacy')}
          </p>
        )}
        {!compact && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <Link
              href="/settings#profile-name"
              className="inline-flex min-h-11 items-center text-xs text-muted-foreground underline underline-offset-4"
            >
              {t('changeName')}
            </Link>
            <Button
              className="min-h-11"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => onVisibilityChange(false)}
            >
              {t('hide')}
            </Button>
          </div>
        )}
      </div>
      {expanded && (
        <div id={listId} className={compact ? 'border-t border-border px-3 pb-3' : 'panel p-4'}>
          <h3 className="px-2 pt-3 pb-2 text-xs font-semibold text-muted-foreground">
            {t(showingTop ? 'leaders' : 'spotlight')}
          </h3>
          {rows.length === 0 ? (
            <p
              className="px-2 py-4 text-sm leading-relaxed text-muted-foreground"
              data-testid="leaderboard-empty"
            >
              {t('empty')}
            </p>
          ) : (
            <ol className="space-y-1" aria-label={t(showingTop ? 'leaders' : 'spotlight')}>
              {rows.map((entry) => {
                const name =
                  entry.displayName || t('anonymousAlias', { number: entry.aliasNumber });
                return (
                  <li
                    key={entry.rank}
                    className={`flex items-center gap-2 rounded-xl px-2 py-3 text-sm ${entry.isCurrentUser ? 'bg-[var(--primary-soft)] text-[var(--primary-text)]' : 'text-foreground'}`}
                    aria-current={entry.isCurrentUser ? 'true' : undefined}
                  >
                    <span className="w-8 shrink-0 text-xs text-muted-foreground tabular-nums">
                      #{entry.rank}
                    </span>
                    {entry.medal && (
                      <span aria-label={t(entry.medal)} title={t(entry.medal)}>
                        {entry.medal === 'gold' ? '🥇' : entry.medal === 'silver' ? '🥈' : '🥉'}
                      </span>
                    )}
                    <span
                      aria-hidden
                      className="grid size-8 shrink-0 place-items-center rounded-full bg-secondary text-xs font-semibold text-muted-foreground"
                    >
                      {Array.from(name)[0]}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {name}
                      {(entry.awardCount ?? 0) > 0 && (
                        <span className="ms-1 text-xs font-normal text-muted-foreground">
                          {t('awardCount', { count: entry.awardCount ?? 0 })}
                        </span>
                      )}
                      {entry.isCurrentUser && (
                        <span className="ms-1 text-xs font-normal">({t('you')})</span>
                      )}
                    </span>
                    <span className="rounded-md border border-border bg-card px-1.5 py-0.5 text-xs font-semibold text-muted-foreground">
                      {entry.language.toUpperCase()}
                    </span>
                    <span className="shrink-0 text-xs font-semibold tabular-nums">
                      {t('weeklyMinutes', { minutes: entry.minutesRead })}
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
          {hasNeighbors && (
            <div className="mt-2 border-t border-border pt-2 text-center">
              <Button
                className="min-h-11"
                size="sm"
                variant="ghost"
                onClick={() => setShowTop(!showTop)}
              >
                {t(showingTop ? 'neighbors' : 'top20')}
              </Button>
            </div>
          )}
          {compact && (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <Link
                href="/settings#profile-name"
                className="inline-flex min-h-11 items-center text-xs text-muted-foreground underline underline-offset-4"
              >
                {t('changeName')}
              </Link>
              <Button
                className="min-h-11"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => onVisibilityChange(false)}
              >
                {t('hide')}
              </Button>
              <p className="w-full text-xs text-muted-foreground">{t('resets')}</p>
            </div>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="px-4 pb-3 text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}

function WeeklyLeaderboard({ compact = false }: { compact?: boolean }) {
  const t = useTranslations('stats.leaderboard');
  const [data, setData] = useState<WeeklyLeaderboard | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    getWeeklyLeaderboard()
      .then((result) => {
        if (live) {
          setData(result);
          setFailed(false);
        }
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [attempt]);
  async function changeVisibility(visible: boolean) {
    setBusy(true);
    setError(undefined);
    try {
      await updateProfile({ leaderboardVisible: visible });
      try {
        setData(await getWeeklyLeaderboard());
      } catch {
        setData(null);
        setFailed(true);
      }
    } catch {
      setError(t('saveFailed'));
    } finally {
      setBusy(false);
    }
  }
  if (!data)
    return (
      <section
        className="panel mb-3 p-4"
        aria-busy={!failed}
        data-testid="weekly-leaderboard-loading"
      >
        <p role={failed ? 'alert' : 'status'} className="text-sm text-muted-foreground">
          {t(failed ? 'loadFailed' : 'loading')}
        </p>
        {failed && (
          <Button
            className="min-h-11"
            size="sm"
            variant="ghost"
            onClick={() => {
              setFailed(false);
              setAttempt((value) => value + 1);
            }}
          >
            {t('retry')}
          </Button>
        )}
      </section>
    );
  return (
    <LeaderboardContent
      data={data}
      compact={compact}
      busy={busy}
      error={error}
      onVisibilityChange={(visible) => void changeVisibility(visible)}
    />
  );
}

export function WeeklyLeaderboardCard() {
  return <WeeklyLeaderboard compact />;
}
export function WeeklyLeaderboardView() {
  return <WeeklyLeaderboard />;
}
