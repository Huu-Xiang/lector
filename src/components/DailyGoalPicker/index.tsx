'use client';

import { useId, useRef, useState } from 'react';
import { Tabs } from '@base-ui/react/tabs';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Slider } from '@/components/ui/slider';
import {
  clampGoalTarget,
  DAILY_GOAL_LIMITS,
  DAILY_GOAL_TICKS,
  goalSliderPosition,
  goalKeyboardTarget,
  goalKey,
  goalSliderTarget,
  type DailyGoal,
} from '@/lib/daily-goal';

export default function DailyGoalPicker({
  goal,
  disabled = false,
  onPreview,
  onCommit,
}: {
  goal: DailyGoal;
  disabled?: boolean;
  onPreview: (goal: DailyGoal) => void;
  onCommit: (goal: DailyGoal) => void;
}) {
  const t = useTranslations('dailyGoal');
  const id = useId();
  const [kind, setKind] = useState(goal.kind);
  const amounts = useRef({ minutes: 5, reviews: 10, [goal.kind]: goal.target });
  const [target, setTarget] = useState(goal.target);
  const [text, setText] = useState(String(goal.target));
  const lastCommit = useRef(goal);
  const lastPreview = useRef(goal);
  const pointerAction = useRef(false);
  const max = DAILY_GOAL_LIMITS[kind][1];
  const ticks = DAILY_GOAL_TICKS[kind];
  const pace =
    target <= ticks[0]
      ? 'easy'
      : target <= ticks[1]
        ? 'steady'
        : target <= ticks[3]
          ? 'focused'
          : 'intense';

  function preview(value: number, nextKind = kind) {
    const next = { kind: nextKind, target: value };
    if (goalKey(lastPreview.current) === goalKey(next)) return;
    lastPreview.current = next;
    onPreview(next);
  }

  function choose(value: number, nextKind = kind, commit = false) {
    if (disabled) return;
    amounts.current[nextKind] = value;
    setTarget(value);
    setText(String(value));
    const next = { kind: nextKind, target: value };
    preview(value, nextKind);
    if (commit && goalKey(lastCommit.current) !== goalKey(next)) {
      lastCommit.current = next;
      onCommit(next);
    }
  }

  function commitText() {
    choose(clampGoalTarget(text, kind, target), kind, true);
  }

  return (
    <div
      className="mt-4 space-y-4"
      data-testid="daily-goal-picker"
      onPointerDownCapture={(event) => {
        pointerAction.current = !!(event.target as HTMLElement).closest(
          'button,[data-testid="daily-goal-slider"]',
        );
      }}
      onPointerUpCapture={() => {
        pointerAction.current = false;
      }}
      onPointerCancelCapture={() => {
        pointerAction.current = false;
      }}
    >
      <Tabs.Root
        value={kind}
        onValueChange={(value) => {
          if (disabled || (value !== 'minutes' && value !== 'reviews')) return;
          setKind(value);
          choose(amounts.current[value], value, true);
        }}
      >
        <Tabs.List
          className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1"
          aria-label={t('editor.type')}
        >
          {(['minutes', 'reviews'] as const).map((value) => (
            <Tabs.Tab
              key={value}
              value={value}
              disabled={disabled}
              data-testid={`daily-goal-kind-${value}`}
              className="min-h-11 rounded-lg px-2 text-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring data-active:bg-card data-active:font-semibold data-active:text-primary data-active:shadow-sm"
            >
              {t(`editor.kind.${value}`)}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        <Tabs.Panel value={kind} className="pt-5 outline-none">
          <div className="flex items-baseline justify-center gap-2">
            <label htmlFor={id} className="sr-only">
              {t(`editor.target.${kind}`)}
            </label>
            <Input
              id={id}
              type="number"
              inputMode="numeric"
              min={1}
              max={max}
              step={1}
              value={text}
              disabled={disabled}
              data-testid="daily-goal-input"
              className="h-auto w-32 [appearance:textfield] rounded-none border-0 border-b border-dashed bg-transparent px-0 py-1 text-center text-5xl leading-tight font-semibold tabular-nums shadow-none md:text-5xl dark:bg-transparent [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              onChange={(event) => {
                setText(event.target.value);
                if (event.target.value !== '') {
                  const value = clampGoalTarget(event.target.value, kind, target);
                  amounts.current[kind] = value;
                  setTarget(value);
                  preview(value);
                }
              }}
              onBlur={() => {
                if (pointerAction.current) {
                  pointerAction.current = false;
                  return;
                }
                commitText();
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  event.currentTarget.blur();
                }
              }}
            />
            <span className="text-sm text-muted-foreground">{t(`editor.unit.${kind}`)}</span>
          </div>
          <div className="my-3 text-center">
            <span
              className="rounded-full bg-primary/10 px-3 py-1 text-xs text-primary"
              data-testid="daily-goal-pace"
            >
              {t(`editor.pace.${pace}`)}
            </span>
          </div>
          <Slider
            min={0}
            max={1000}
            step={1}
            value={goalSliderPosition(target, kind)}
            disabled={disabled}
            label={t(`editor.target.${kind}`)}
            valueText={`${target} ${t(`editor.unit.${kind}`)}`}
            data-testid="daily-goal-slider"
            onKeyDownCapture={(event) => {
              const next = goalKeyboardTarget(
                event.key,
                amounts.current[kind],
                kind,
                event.shiftKey,
              );
              if (next === undefined) return;
              event.preventDefault();
              event.stopPropagation();
              choose(next);
            }}
            onKeyUpCapture={(event) => {
              if (goalKeyboardTarget(event.key, amounts.current[kind], kind) === undefined) return;
              event.preventDefault();
              event.stopPropagation();
              choose(amounts.current[kind], kind, true);
            }}
            onValueChange={(value) => choose(goalSliderTarget(value, kind))}
            onValueCommitted={(value) => choose(goalSliderTarget(value, kind), kind, true)}
          />
          <div className="relative mx-3 h-11">
            {ticks.map((value, index) => (
              <Button
                key={value}
                type="button"
                variant="ghost"
                disabled={disabled}
                aria-label={t(`preset.${kind}`, { count: value })}
                data-testid={`daily-goal-target-${value}`}
                className="absolute top-0 h-11 min-w-8 -translate-x-1/2 rounded-lg px-1 text-xs font-normal text-muted-foreground before:absolute before:top-0 before:h-1 before:w-px before:bg-border"
                style={{ left: `${goalSliderPosition(value, kind) / 10}%` }}
                onClick={() => choose(value, kind, true)}
              >
                {value}
                {index === ticks.length - 1 ? '+' : ''}
              </Button>
            ))}
          </div>
          <div className="mt-1 flex justify-between text-xs text-muted-foreground">
            <span>1 {t(`editor.unit.${kind}`)}</span>
            <span>
              {max} {t(`editor.unit.${kind}`)}
            </span>
          </div>
          <p className="mt-3 text-center text-xs text-muted-foreground">{t('editor.inputHint')}</p>
        </Tabs.Panel>
      </Tabs.Root>
    </div>
  );
}
