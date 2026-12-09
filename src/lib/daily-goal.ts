/** Mirrors api/src/lib/daily-goal.ts: the daily goal behind the streak. */
export type DailyGoalKind = 'minutes' | 'reviews';

export interface DailyGoal {
  kind: DailyGoalKind;
  target: number;
}

export const DEFAULT_DAILY_GOAL: DailyGoal = { kind: 'minutes', target: 5 };

export const DAILY_GOAL_PRESETS: DailyGoal[] = [
  { kind: 'minutes', target: 5 },
  { kind: 'minutes', target: 10 },
  { kind: 'minutes', target: 15 },
  { kind: 'minutes', target: 20 },
  { kind: 'minutes', target: 30 },
  { kind: 'reviews', target: 10 },
  { kind: 'reviews', target: 20 },
  { kind: 'reviews', target: 30 },
];

export const goalKey = (goal: DailyGoal) => `${goal.kind}:${goal.target}`;

/** Fired on window after a write that changes today's stats or the goal. */
export const DAILY_STATS_EVENT = 'readfox:daily-stats';

export interface StreakStatus {
  streak: number;
  longest: number;
  practicedToday: boolean;
  goal: DailyGoal;
  goalProgress: number;
  goalProgressByKind?: Record<DailyGoalKind, number>;
  goalMetToday: boolean;
}

// Keep the bounds in step with api/src/lib/daily-goal.ts.
export const DAILY_GOAL_LIMITS: Record<DailyGoalKind, [number, number]> = {
  minutes: [1, 500],
  reviews: [1, 999],
};

export const DAILY_GOAL_TICKS: Record<DailyGoalKind, number[]> = {
  minutes: [5, 15, 30, 60],
  reviews: [10, 20, 50, 100],
};

export function clampGoalTarget(value: string | number, kind: DailyGoalKind, fallback: number) {
  const number = typeof value === 'string' && value.trim() === '' ? NaN : Number(value);
  const [min, max] = DAILY_GOAL_LIMITS[kind];
  return Number.isFinite(number) ? Math.max(min, Math.min(max, Math.round(number))) : fallback;
}

export function goalSliderPosition(target: number, kind: DailyGoalKind) {
  return (Math.log(target) / Math.log(DAILY_GOAL_LIMITS[kind][1])) * 1000;
}

export function goalSliderTarget(position: number, kind: DailyGoalKind) {
  return clampGoalTarget(
    Math.exp((position / 1000) * Math.log(DAILY_GOAL_LIMITS[kind][1])),
    kind,
    1,
  );
}

export function previewGoal(status: StreakStatus, goal: DailyGoal): StreakStatus {
  const goalProgress =
    status.goalProgressByKind?.[goal.kind] ??
    (status.goal.kind === goal.kind ? status.goalProgress : 0);
  return { ...status, goal, goalProgress, goalMetToday: goalProgress >= goal.target };
}

export function displayedGoalStatus(status: StreakStatus, preview: StreakStatus | null) {
  return preview ? previewGoal(status, preview.goal) : status;
}

export function goalKeyboardTarget(
  key: string,
  target: number,
  kind: DailyGoalKind,
  shift = false,
): number | undefined {
  const delta = shift ? 10 : 1;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowUp':
      return clampGoalTarget(target + delta, kind, target);
    case 'ArrowLeft':
    case 'ArrowDown':
      return clampGoalTarget(target - delta, kind, target);
    case 'PageUp':
      return clampGoalTarget(target + 10, kind, target);
    case 'PageDown':
      return clampGoalTarget(target - 10, kind, target);
    case 'Home':
      return 1;
    case 'End':
      return DAILY_GOAL_LIMITS[kind][1];
    default:
      return undefined;
  }
}
