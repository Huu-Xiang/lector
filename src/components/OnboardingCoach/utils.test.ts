import { describe, expect, it } from 'vitest';
import { coachStage } from './utils';

describe('coachStage', () => {
  it('offers review immediately after the first saved word', () => {
    expect(coachStage(1, 1, false)).toBe('practice');
    expect(coachStage(1, 1, true)).toBe('practice');
  });
  it('keeps lookup and save guidance before the first save', () => {
    expect(coachStage(0, 0, false)).toBe('lookup');
    expect(coachStage(0, 1, false)).toBe('save');
    expect(coachStage(0, 1, true)).toBe('lookup');
  });
});
