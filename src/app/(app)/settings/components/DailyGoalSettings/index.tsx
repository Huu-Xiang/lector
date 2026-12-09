'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import DailyGoalEditor from '@/components/DailyGoalEditor';
import { getStreak, peekStreak } from '@/lib/data-layer';
import { DEFAULT_DAILY_GOAL } from '@/lib/daily-goal';

export default function DailyGoalSettings({ compact = false }: { compact?: boolean }) {
  const t = useTranslations('dailyGoal');
  const common = useTranslations('library.common');
  const [saved, setGoal] = useState(() => peekStreak()?.goal);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const goal = saved ?? DEFAULT_DAILY_GOAL;

  useEffect(() => {
    let live = true;
    getStreak({ fresh: compact })
      .then((status) => {
        if (live) setGoal(status.goal);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [attempt, compact]);

  if (compact) {
    return (
      <section id="daily-goal" className="scroll-mt-20" data-testid="daily-goal-settings">
        {saved ? (
          <DailyGoalEditor
            onSaved={setGoal}
            trigger={
              <button
                type="button"
                data-testid="settings-daily-goal-edit"
                className="flex min-h-11 w-full flex-wrap items-center gap-x-2 px-3 py-2 text-start text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring active:bg-accent"
              >
                <span className="flex-1 font-semibold">{t('settingsLabel')}</span>
                <span className="text-xs text-muted-foreground">
                  {t(`preset.${goal.kind}`, { count: goal.target })}
                </span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              </button>
            }
          />
        ) : (
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
            <span className="font-semibold">{t('settingsLabel')}</span>
            {failed ? (
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setFailed(false);
                  retry((value) => value + 1);
                }}
              >
                {common('tryAgain')}
              </Button>
            ) : (
              <Spinner size="sm" label={t('settingsLabel')} />
            )}
          </div>
        )}
      </section>
    );
  }

  return (
    <section id="daily-goal" className="panel scroll-mt-20 p-6" data-testid="daily-goal-settings">
      <h2 className="mb-1 text-lg font-semibold text-foreground">{t('settingsLabel')}</h2>
      <p className="mb-3 text-sm text-muted-foreground">{t('settingsHint')}</p>
      <DailyGoalEditor
        onSaved={setGoal}
        trigger={
          <Button type="button" variant="outline" data-testid="settings-daily-goal-edit">
            {t(`preset.${goal.kind}`, { count: goal.target })}
          </Button>
        }
      />
    </section>
  );
}
