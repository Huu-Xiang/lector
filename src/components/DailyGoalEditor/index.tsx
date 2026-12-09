'use client';

import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactElement,
  type Ref,
} from 'react';
import { Popover } from '@base-ui/react/popover';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import DailyGoalPicker from '@/components/DailyGoalPicker';
import { getStreak, setDailyGoal } from '@/lib/data-layer';
import { useIsNativeApp } from '@/lib/native-app';
import { goalKey, previewGoal, type DailyGoal, type StreakStatus } from '@/lib/daily-goal';

export default function DailyGoalEditor({
  trigger,
  showProgress = false,
  onSaved,
  onSaveStart,
  onPreview,
  onStatus,
}: {
  trigger: ReactElement;
  showProgress?: boolean;
  onSaved?: (goal: DailyGoal) => void;
  onSaveStart?: () => void;
  onPreview?: (status: StreakStatus | null) => void;
  onStatus?: (status: StreakStatus) => void;
}) {
  const t = useTranslations('dailyGoal');
  const nativeApp = useIsNativeApp();
  const [open, setOpen] = useState(false);
  const busy = useRef(false);
  const closeAfterSave = useRef(false);
  const contentRef = useRef<{ commit: () => void } | null>(null);
  function changeOpen(next: boolean) {
    if (!next) contentRef.current?.commit();
    if (busy.current) {
      if (!next) closeAfterSave.current = true;
      return;
    }
    closeAfterSave.current = false;
    onPreview?.(null);
    setOpen(next);
  }
  const content = open ? (
    <GoalContent
      ref={contentRef}
      showProgress={showProgress}
      onSaved={onSaved}
      onSaveStart={onSaveStart}
      onPreview={onPreview}
      onStatus={(status) => onStatus?.(status)}
      onBusy={(saving, failed) => {
        busy.current = saving;
        if (!saving && closeAfterSave.current) {
          if (failed) closeAfterSave.current = false;
          else {
            closeAfterSave.current = false;
            onPreview?.(null);
            setOpen(false);
          }
        }
      }}
      onClose={() => changeOpen(false)}
    />
  ) : null;

  if (nativeApp) {
    return (
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogTrigger render={trigger} />
        <DialogContent
          data-testid="daily-goal-editor"
          viewportClassName="items-end px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:items-center"
          className="max-h-[calc(100dvh-2rem-env(safe-area-inset-bottom))] max-w-sm overflow-y-auto p-5 motion-reduce:transition-none"
        >
          <DialogTitle className="text-base">{t('changeGoal')}</DialogTitle>
          {content}
        </DialogContent>
      </Dialog>
    );
  }
  return (
    <Popover.Root open={open} onOpenChange={changeOpen}>
      <Popover.Trigger render={trigger} />
      <Popover.Portal>
        <Popover.Positioner sideOffset={10} align="end" className="z-50">
          <Popover.Popup
            data-testid="daily-goal-menu"
            className="max-h-[var(--available-height)] w-80 max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-2xl border border-border bg-popover p-5 text-popover-foreground shadow-xl outline-none"
          >
            <Popover.Title className="text-base font-semibold">{t('changeGoal')}</Popover.Title>
            {content}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function GoalContent({
  ref,
  showProgress,
  onSaved,
  onSaveStart,
  onPreview,
  onStatus,
  onBusy,
  onClose,
}: {
  ref?: Ref<{ commit: () => void }>;
  showProgress: boolean;
  onSaved?: (goal: DailyGoal) => void;
  onSaveStart?: () => void;
  onPreview?: (status: StreakStatus) => void;
  onStatus: (status: StreakStatus) => void;
  onBusy: (saving: boolean, failed?: boolean) => void;
  onClose: () => void;
}) {
  const t = useTranslations('dailyGoal');
  const common = useTranslations('library.common');
  const [status, setStatus] = useState<StreakStatus>();
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<DailyGoal>();
  const [revision, resetPicker] = useState(0);
  const confirmed = useRef<StreakStatus | null>(null);
  const busy = useRef(false);
  const alive = useRef(true);
  const draft = useRef<DailyGoal | null>(null);
  const queued = useRef<DailyGoal | null>(null);
  const inFlight = useRef<DailyGoal | null>(null);
  const callbacks = useRef({ onPreview, onStatus });
  callbacks.current = { onPreview, onStatus };

  useEffect(() => {
    alive.current = true;
    let live = true;
    getStreak({ fresh: true })
      .then((next) => {
        if (!live) return;
        confirmed.current = next;
        setStatus(next);
        callbacks.current.onStatus(next);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
      alive.current = false;
    };
  }, [attempt]);

  function preview(goal: DailyGoal) {
    if (!confirmed.current) return;
    draft.current = goal;
    const next = previewGoal(confirmed.current, goal);
    setStatus(next);
    onPreview?.(next);
  }

  async function save(goal: DailyGoal) {
    if (!confirmed.current || (!busy.current && goalKey(confirmed.current.goal) === goalKey(goal)))
      return;
    if (inFlight.current && goalKey(inFlight.current) === goalKey(goal)) {
      queued.current = null;
      return;
    }
    queued.current = goal;
    if (busy.current) return;
    busy.current = true;
    onBusy(true);
    setSaving(true);
    setSaveError(undefined);
    let failedWrite = false;
    try {
      while (queued.current && alive.current) {
        const requested: DailyGoal = queued.current;
        queued.current = null;
        const previous: StreakStatus = confirmed.current!;
        if (goalKey(previous.goal) === goalKey(requested)) {
          failedWrite = false;
          setSaveError(undefined);
          setStatus(previous);
          onPreview?.(previous);
          continue;
        }
        inFlight.current = requested;
        onSaveStart?.();
        try {
          await setDailyGoal(requested);
          const next: StreakStatus = await getStreak({ fresh: true }).catch(() =>
            previewGoal(previous, requested),
          );
          if (!alive.current) return;
          confirmed.current = next;
          onStatus(next);
          onSaved?.(next.goal);
          failedWrite = false;
          setSaveError(undefined);
          if (!draft.current || goalKey(draft.current) === goalKey(requested)) {
            draft.current = next.goal;
            setStatus(next);
            onPreview?.(next);
            if (saveError || goalKey(next.goal) !== goalKey(requested))
              resetPicker((value) => value + 1);
          } else {
            const shown = previewGoal(next, draft.current);
            setStatus(shown);
            onPreview?.(shown);
          }
        } catch {
          if (!alive.current) return;
          failedWrite = true;
          setSaveError(requested);
          if (
            !queued.current &&
            (!draft.current || goalKey(draft.current) === goalKey(requested))
          ) {
            draft.current = previous.goal;
            setStatus(previous);
            onPreview?.(previous);
            resetPicker((value) => value + 1);
          }
        } finally {
          inFlight.current = null;
        }
      }
    } finally {
      busy.current = false;
      onBusy(false, failedWrite);
      if (alive.current) setSaving(false);
    }
  }

  useImperativeHandle(ref, () => ({
    commit: () => {
      if (draft.current) void save(draft.current);
    },
  }));

  if (!status) {
    return (
      <div className="mt-3 flex items-center justify-between gap-2">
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
        <Button type="button" variant="ghost" onClick={onClose}>
          {common('close')}
        </Button>
      </div>
    );
  }
  const amount = t(`amount.${status.goal.kind}`, {
    done: Math.min(status.goalProgress, status.goal.target),
    target: status.goal.target,
  });
  return (
    <>
      {showProgress && (
        <div className="mt-2 border-b border-border pb-4">
          <p className="text-sm font-semibold tabular-nums">{t('todayProgress', { amount })}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {t('streakLine', { count: status.streak })} ·{' '}
            {t('longestLine', { count: status.longest })}
          </p>
        </div>
      )}
      <DailyGoalPicker
        key={revision}
        goal={confirmed.current?.goal ?? status.goal}
        onPreview={preview}
        onCommit={(goal) => void save(goal)}
      />
      {saveError && (
        <div role="alert" className="mt-3 text-sm text-destructive">
          {t('saveFailed')}
          <Button
            type="button"
            variant="ghost"
            disabled={saving}
            onClick={() => {
              preview(saveError);
              void save(saveError);
            }}
          >
            {common('tryAgain')}
          </Button>
        </div>
      )}
      <div className="mt-3 flex items-center justify-between gap-2 border-t border-border pt-3">
        <span role="status" className="text-xs text-muted-foreground">
          {saving
            ? common('saving')
            : saveError
              ? null
              : confirmed.current && goalKey(status.goal) !== goalKey(confirmed.current.goal)
                ? t('editor.adjusting')
                : t('editor.saved')}
        </span>
        <Button type="button" variant="ghost" onClick={onClose}>
          {common('close')}
        </Button>
      </div>
    </>
  );
}
