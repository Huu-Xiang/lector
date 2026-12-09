import { describe, expect, it } from 'vitest';
import {
  clampGoalTarget,
  displayedGoalStatus,
  goalSliderPosition,
  goalSliderTarget,
  previewGoal,
  type StreakStatus,
} from './daily-goal';

describe('daily goal slider', () => {
  it.each([
    ['minutes', 500],
    ['reviews', 999],
  ] as const)('maps every %s integer back to itself', (kind, max) => {
    for (let target = 1; target <= max; target++)
      expect(goalSliderTarget(goalSliderPosition(target, kind), kind)).toBe(target);
    expect(goalSliderTarget(0, kind)).toBe(1);
    expect(goalSliderTarget(1000, kind)).toBe(max);
    expect(goalSliderPosition(60, kind)).toBeGreaterThan(500);
  });
  it('retains the last valid value for blank and non-finite input', () => {
    for (const value of ['', ' ', 'bad', NaN, Infinity])
      expect(clampGoalTarget(value, 'minutes', 45)).toBe(45);
  });
  it('uses the correct app-wide progress when switching units', () => {
    const status: StreakStatus = {
      goal: { kind: 'minutes', target: 5 },
      goalProgress: 7,
      goalProgressByKind: { minutes: 7, reviews: 12 },
      streak: 2,
      longest: 3,
      goalMetToday: true,
      practicedToday: true,
    };
    expect(previewGoal(status, { kind: 'reviews', target: 20 })).toMatchObject({
      goalProgress: 12,
      goalMetToday: false,
    });
    expect(previewGoal(status, { kind: 'reviews', target: 10 })).toMatchObject({
      goalProgress: 12,
      goalMetToday: true,
    });
    expect(previewGoal(status, { kind: 'minutes', target: 500 })).toMatchObject({
      goalProgress: 7,
      goalMetToday: false,
    });
  });
});

it('clearing an editor preview reveals the latest authoritative progress', () => {
  const latest: StreakStatus = {
    goal: { kind: 'minutes', target: 5 },
    goalProgress: 4,
    goalProgressByKind: { minutes: 4, reviews: 15 },
    streak: 0,
    longest: 2,
    practicedToday: true,
    goalMetToday: false,
  };
  const stale: StreakStatus = { ...latest, goalProgress: 1, goal: { kind: 'reviews', target: 20 } };
  expect(displayedGoalStatus(latest, stale).goalProgress).toBe(15);
  expect(displayedGoalStatus(latest, null)).toBe(latest);
});
