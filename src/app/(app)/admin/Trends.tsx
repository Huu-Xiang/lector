'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useIsDark } from '@/utils/hooks';
import { darkChartTheme, lightChartTheme } from '@/components/VocabGrowthChart/theme';
import { getAdminTrends, type AdminTrendRange, type AdminTrends } from '@/lib/admin-client';
import StatCard from './StatCard';
import { fetchPlanPrices, type PlanPrice } from '@/lib/plan-prices';

const RANGES: AdminTrendRange[] = [7, 30, 90];

// Concrete hex: recharts SVG props do not resolve CSS variables. Same as --chart-1..3.
const COLORS = {
  light: ['#2f8a76', '#c0744f', '#cf9a3d'],
  dark: ['#54ab92', '#d18c63', '#d7a64c'],
};

function yuan(fen: number): string {
  return `¥${(fen / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

function percent(part: number, whole: number): string {
  return whole === 0 ? '—' : `${Math.round((part / whole) * 100)}%`;
}

function shortDate(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function ChartCard({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        {note && <span className="text-xs text-muted-foreground">{note}</span>}
      </div>
      {children}
    </div>
  );
}

export default function Trends() {
  const [range, setRange] = useState<AdminTrendRange>(30);
  const [data, setData] = useState<AdminTrends | null>(null);
  const [failed, setFailed] = useState(false);
  const [prices, setPrices] = useState<PlanPrice[] | null>(null);
  const isDark = useIsDark();
  const theme = isDark ? darkChartTheme : lightChartTheme;
  const [c1, c2, c3] = isDark ? COLORS.dark : COLORS.light;

  useEffect(() => {
    void fetchPlanPrices().then(setPrices);
  }, []);

  useEffect(() => {
    let cancelled = false;
    getAdminTrends(range)
      .then((next) => {
        if (cancelled) return;
        setData(next);
        setFailed(false);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [range]);

  const chartData = (data?.daily ?? []).map((d) => ({ ...d, label: shortDate(d.date) }));
  const signups = data?.funnel.signedUp ?? 0;
  const avgActive = chartData.length
    ? chartData.reduce((sum, d) => sum + d.active, 0) / chartData.length
    : 0;
  const peakActive = chartData.reduce((max, d) => Math.max(max, d.active), 0);
  const axis = {
    stroke: theme.axis,
    fontSize: 12,
    tickLine: false,
    axisLine: { stroke: theme.grid },
  };
  const tooltip = {
    cursor: { fill: theme.grid, opacity: 0.4 },
    contentStyle: {
      borderRadius: 8,
      border: `1px solid ${theme.grid}`,
      background: isDark ? '#211d16' : '#fffdf7',
      color: isDark ? '#ece5d6' : '#2c2a23',
      fontSize: 12,
    },
  };

  const funnelSteps = data
    ? [
        { label: 'Signed up', n: data.funnel.signedUp },
        { label: 'Verified email', n: data.funnel.verified },
        { label: 'Finished setup', n: data.funnel.finishedSetup },
        { label: 'Studied once', n: data.funnel.studied },
        { label: 'Finished guided tour', n: data.funnel.finishedOnboarding },
        { label: 'Came back another day', n: data.funnel.cameBack },
      ]
    : [];

  const sourceRows = data?.sources.sources ?? [];
  const langRows = Object.entries(data?.sources.langs ?? {})
    .filter(([, n]) => n.visits > 0 || n.signups > 0)
    .sort(([, a], [, b]) => b.visits - a.visits || b.signups - a.signups);
  const subscriptions = data?.growth.subscriptions ?? [];
  let mrr: number | null = prices ? 0 : null;
  for (const row of subscriptions) {
    const price = prices?.find((item) => item.plan === row.plan && item.cycle === row.cycle);
    if (
      !price?.unitPrice ||
      price.unitPrice.currencyCode !== 'USD' ||
      !Number.isFinite(Number(price.unitPrice.amount))
    ) {
      mrr = null;
      break;
    }
    if (mrr !== null)
      mrr += ((Number(price.unitPrice.amount) / 100) * row.count) / (row.cycle === 'year' ? 12 : 1);
  }

  return (
    <section className="mb-8">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold tracking-wide text-muted-foreground uppercase">
          Trends{' '}
          <Link
            href="/admin/funnel"
            className="ml-2 text-xs text-primary normal-case hover:underline"
          >
            Full conversion funnel →
          </Link>
        </h2>
        <div className="flex items-center gap-3">
          {data && (
            <span className="text-xs text-muted-foreground">
              UTC days · {data.excludedAccounts} operator account
              {data.excludedAccounts === 1 ? '' : 's'} left out
            </span>
          )}
          <div className="flex rounded-lg border border-border p-0.5">
            {RANGES.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRange(r)}
                aria-pressed={range === r}
                className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                  range === r
                    ? 'bg-primary/15 text-primary'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {r} days
              </button>
            ))}
          </div>
        </div>
      </div>

      {failed && !data && <p className="text-sm text-destructive">Could not load the trends.</p>}

      {data && (
        <>
          <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard
              label={`New accounts (${range}d)`}
              value={signups}
              hint={`${data.funnel.verified} verified (${percent(data.funnel.verified, signups)})`}
            />
            <StatCard
              label="Daily active (avg)"
              value={avgActive.toFixed(1)}
              hint={`peak ${peakActive}`}
            />
            <StatCard
              label="Back next day"
              value={percent(data.retention.nextDay.returned, data.retention.nextDay.eligible)}
              hint={`${data.retention.nextDay.returned} of ${data.retention.nextDay.eligible} · a week later ${percent(
                data.retention.afterWeek.returned,
                data.retention.afterWeek.eligible,
              )} (${data.retention.afterWeek.returned} of ${data.retention.afterWeek.eligible})`}
            />
            <StatCard
              label={`RMB revenue (${range}d)`}
              value={yuan(data.rmb.fen)}
              hint={`${data.rmb.orders} orders · ${data.rmb.refundedOrders} refunded (${yuan(data.rmb.refundedFen)})`}
            />
          </div>

          <div className="mb-3 grid gap-3 lg:grid-cols-2">
            <ChartCard title="New accounts and active learners">
              <ResponsiveContainer width="100%" height={220}>
                <ComposedChart data={chartData} margin={{ top: 5, right: 5, left: -20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={theme.grid} vertical={false} />
                  <XAxis dataKey="label" {...axis} minTickGap={24} />
                  <YAxis {...axis} allowDecimals={false} />
                  <Tooltip {...tooltip} />
                  <Legend wrapperStyle={{ fontSize: 12, color: theme.legend }} />
                  <Bar
                    isAnimationActive={false}
                    dataKey="signups"
                    name="New accounts"
                    fill={c2}
                    radius={[3, 3, 0, 0]}
                  />
                  <Line
                    isAnimationActive={false}
                    type="linear"
                    dataKey="active"
                    name="Active learners"
                    stroke={c1}
                    strokeWidth={2}
                    dot={false}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </ChartCard>

            <ChartCard
              title="Lookups and AI translations"
              note="paid AI calls are counted per month (Rich AI above)"
            >
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={chartData} margin={{ top: 5, right: 5, left: -20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={theme.grid} vertical={false} />
                  <XAxis dataKey="label" {...axis} minTickGap={24} />
                  <YAxis {...axis} allowDecimals={false} />
                  <Tooltip {...tooltip} />
                  <Legend wrapperStyle={{ fontSize: 12, color: theme.legend }} />
                  <Bar
                    isAnimationActive={false}
                    dataKey="lookups"
                    name="Lookups"
                    stackId="ai"
                    fill={c1}
                  />
                  <Bar
                    isAnimationActive={false}
                    dataKey="freePhraseTranslations"
                    name="Phrase (Free)"
                    stackId="ai"
                    fill={c2}
                  />
                  <Bar
                    isAnimationActive={false}
                    dataKey="freeContextTranslations"
                    name="In context (Free)"
                    stackId="ai"
                    fill={c3}
                    radius={[3, 3, 0, 0]}
                  />
                </BarChart>
              </ResponsiveContainer>
            </ChartCard>
          </div>

          <ChartCard title={`New-account funnel (${range}d)`} note="accounts created in this range">
            <ul className="space-y-2">
              {funnelSteps.map((step) => (
                <li
                  key={step.label}
                  className="grid grid-cols-[7.5rem_1fr_5.5rem] items-center gap-3 sm:grid-cols-[10rem_1fr_6.5rem]"
                >
                  <span className="text-sm text-foreground">{step.label}</span>
                  <div className="h-2.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-primary"
                      style={{ width: signups ? `${(step.n / signups) * 100}%` : '0%' }}
                    />
                  </div>
                  <span className="text-right text-sm text-muted-foreground tabular-nums">
                    {step.n} · {percent(step.n, signups)}
                  </span>
                </li>
              ))}
            </ul>
          </ChartCard>

          <div className="mt-3">
            <ChartCard
              title="Channel groups"
              note="First-touch counts; invites overlap other channels and have no visit count"
            >
              <div className="overflow-x-auto">
                <table className="w-full text-sm tabular-nums">
                  <thead>
                    <tr className="text-left text-xs text-muted-foreground">
                      <th>Channel</th>
                      <th className="text-right">Visits</th>
                      <th className="text-right">Sign-ups</th>
                      <th className="text-right">Sign-up rate</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.channelGroups.map((row) => (
                      <tr key={row.group} className="border-t border-border">
                        <td className="py-1">{row.group}</td>
                        <td className="text-right">{row.visits ?? '—'}</td>
                        <td className="text-right">{row.signups}</td>
                        <td className="text-right">
                          {row.visits === null ? '—' : percent(row.signups, row.visits)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </ChartCard>
          </div>
          <div className="mt-3 grid gap-3 lg:grid-cols-3">
            {[
              ['quota_hit', 'Quota hits'],
              ['import_finished', 'Import channels'],
              ['content_selected', 'Content sources'],
            ].map(([event, title]) => (
              <ChartCard key={event} title={title} note="Aggregate event counts">
                {data.productBreakdown.filter((row) => row.event === event).length === 0 ? (
                  <p className="text-sm text-muted-foreground">No events in this range.</p>
                ) : (
                  <ul className="space-y-1">
                    {data.productBreakdown
                      .filter((row) => row.event === event)
                      .map((row) => (
                        <li key={row.feature} className="flex justify-between gap-3 text-sm">
                          <span>
                            {row.feature.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ')}
                          </span>
                          <span className="tabular-nums">{row.count}</span>
                        </li>
                      ))}
                  </ul>
                )}
              </ChartCard>
            ))}
          </div>
          <div className="mt-3 grid gap-3 lg:grid-cols-2">
            <ChartCard
              title="Vocab tests by language"
              note="Event counts in the selected UTC dates"
            >
              {data.vocabTests.length === 0 ? (
                <p className="text-sm text-muted-foreground">No vocab tests in this range.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm tabular-nums">
                    <thead>
                      <tr className="text-left text-xs text-muted-foreground">
                        <th>Language</th>
                        <th className="text-right">Started</th>
                        <th className="text-right">Finished</th>
                        <th className="text-right">Completion</th>
                        <th className="text-right">Level applied</th>
                        <th className="text-right">Book opened</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.vocabTests.map((row) => (
                        <tr key={row.language} className="border-t border-border">
                          <td className="py-1">{row.language}</td>
                          <td className="text-right">{row.started}</td>
                          <td className="text-right">{row.finished}</td>
                          <td className="text-right">{percent(row.finished, row.started)}</td>
                          <td className="text-right">{row.levelApplied}</td>
                          <td className="text-right">{row.bookOpened}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </ChartCard>
            <ChartCard title="Core feature usage" note="Event counts in the selected UTC dates">
              <ul className="space-y-1">
                {data.coreFeatureUsage.map((row) => (
                  <li key={row.event} className="flex justify-between gap-3 text-sm">
                    <span>
                      {(
                        {
                          reading_opened: 'Reading opened',
                          word_lookup: 'Word lookups',
                          word_saved: 'Words saved',
                          review_completed: 'Reviews completed',
                          audio_started: 'Audio started',
                          import_finished: 'Imports finished',
                          quiz_started: 'Vocab tests started',
                        } as Record<string, string>
                      )[row.event] ?? row.event}
                    </span>
                    <span className="tabular-nums">{row.count}</span>
                  </li>
                ))}
              </ul>
            </ChartCard>
          </div>
          <div className="mt-3 grid gap-3 lg:grid-cols-3">
            <ChartCard
              title="Invites and redemption"
              note="All-time, except invite claims in range"
            >
              <p className="text-sm">
                {data.growth.inviteCodes} invite codes · {data.growth.invitesInRange} claims in
                range · {data.growth.invitesTotal} claims total · {data.growth.inviteGrants} invite
                grants
              </p>
              <p className="mt-2 text-sm">
                {data.growth.redeemers} redeemers · {data.growth.activeRedeemers} active after
                redemption · {data.growth.paidRedeemers} later paid (
                {percent(data.growth.paidRedeemers, data.growth.redeemers)})
              </p>
              <p className="mt-2 text-xs text-muted-foreground">
                Activity and Paddle payments use retained events, so older conversions may be
                missing. RMB orders use payment dates.
              </p>
            </ChartCard>
            <ChartCard
              title={`Popular public books (${range}d)`}
              note="Distinct learners who added or read a book in this range"
            >
              {data.growth.books.length ? (
                <ol className="space-y-1">
                  {data.growth.books.map((book, index) => (
                    <li
                      key={`${book.title}-${index}`}
                      className="flex justify-between gap-2 text-sm"
                    >
                      <span>{book.title}</span>
                      <span>{book.learners}</span>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="text-sm text-muted-foreground">No public books yet.</p>
              )}
            </ChartCard>
            <ChartCard
              title="Revenue and AI usage"
              note="Paddle MRR is an estimate at current USD list prices"
            >
              <p className="text-sm">
                Estimated Paddle MRR: {mrr === null ? '—' : `$${mrr.toFixed(2)}`}
              </p>
              <p className="text-sm">
                {subscriptions.map((row) => `${row.plan}/${row.cycle}: ${row.count}`).join(' · ') ||
                  'No active subscriptions'}
              </p>
              <p className="mt-2 text-sm">
                RMB net: {yuan(data.rmb.fen)} · {data.rmb.refundedOrders} refunds (
                {percent(data.rmb.refundedOrders, data.rmb.orders + data.rmb.refundedOrders)})
              </p>
              <p className="mt-2 text-sm">
                {data.growth.ai.calls} AI calls ·{' '}
                {data.growth.ai.activeLearners
                  ? (data.growth.ai.calls / data.growth.ai.activeLearners).toFixed(2)
                  : '—'}{' '}
                calls per active learner
              </p>
              <p className="text-sm">
                Tokens: {data.growth.ai.tokenInput.toLocaleString()} input /{' '}
                {data.growth.ai.tokenOutput.toLocaleString()} output /{' '}
                {data.growth.ai.tokenTotal.toLocaleString()} total ·{' '}
                {percent(data.growth.ai.tokenSamples, data.growth.ai.calls)} sampled
              </p>
              <p className="text-xs text-muted-foreground">
                Sampled-token estimate at illustrative $0.50 per million total tokens:{' '}
                {data.growth.ai.tokenSamples
                  ? `$${((data.growth.ai.tokenTotal * 0.5) / 1000000).toFixed(4)}`
                  : '—'}
                . Excludes unsampled calls.
              </p>
            </ChartCard>
          </div>
          <div className="mt-3">
            <ChartCard
              title={`Traffic sources (${range}d)`}
              note="anonymous daily counts; no account link, no IP"
            >
              {sourceRows.length === 0 ? (
                <p className="text-sm text-muted-foreground">No visits counted yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm tabular-nums">
                    <thead>
                      <tr className="text-left text-xs text-muted-foreground">
                        <th className="py-1 pr-3 font-medium">Source</th>
                        <th className="px-3 py-1 text-right font-medium">Visits</th>
                        <th className="px-3 py-1 text-right font-medium">Sign-ups</th>
                        <th className="py-1 pl-3 text-right font-medium">Sign-up rate</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sourceRows.map((row) => (
                        <tr key={row.source} className="border-t border-border">
                          <td className="py-1 pr-3 text-foreground">{row.source}</td>
                          <td className="px-3 py-1 text-right">{row.visits}</td>
                          <td className="px-3 py-1 text-right">{row.signups}</td>
                          <td className="py-1 pl-3 text-right">
                            {percent(row.signups, row.visits)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {langRows.length > 0 && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Browser language:{' '}
                      {langRows
                        .map(
                          ([lang, n]) =>
                            `${lang} ${n.visits} visits, ${n.signups} sign-ups (${percent(n.signups, n.visits)})`,
                        )
                        .join(' · ')}
                    </p>
                  )}
                </div>
              )}
            </ChartCard>
          </div>
        </>
      )}
    </section>
  );
}
