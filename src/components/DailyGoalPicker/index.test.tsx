import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => ({ slots: [] as unknown[], cursor: 0 }));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useId: () => 'goal-input',
  useState: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.slots)) hooks.slots[index] = initial;
    return [
      hooks.slots[index],
      (next: unknown) => {
        hooks.slots[index] = typeof next === 'function' ? next(hooks.slots[index]) : next;
      },
    ];
  },
  useRef: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.slots)) hooks.slots[index] = { current: initial };
    return hooks.slots[index];
  },
}));
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('@base-ui/react/tabs', () => ({
  Tabs: { Root: 'tabs-root', List: 'tabs-list', Tab: 'tabs-tab', Panel: 'tabs-panel' },
}));
import DailyGoalPicker from './index';
import { goalSliderPosition, type DailyGoal } from '@/lib/daily-goal';

type Node = ReactElement<Record<string, unknown>>;
function find(node: ReactNode, predicate: (element: Node) => boolean): Node {
  const result: Node[] = [];
  function walk(value: ReactNode) {
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (!isValidElement<Record<string, unknown>>(value)) return;
    if (predicate(value)) result.push(value);
    walk(value.props.children as ReactNode);
  }
  walk(node);
  if (!result.length) throw new Error('Missing control');
  return result[0];
}
function event(node: Node, name: string, value?: unknown) {
  (node.props[name] as (event: unknown) => void)(value);
}
beforeEach(() => {
  hooks.slots = [];
  hooks.cursor = 0;
});
function picker(goal: DailyGoal = { kind: 'minutes', target: 5 }) {
  const onPreview = vi.fn();
  const onCommit = vi.fn();
  let disabled = false;
  const render = () => {
    hooks.cursor = 0;
    return DailyGoalPicker({ goal, onPreview, onCommit, disabled });
  };
  const control = (id: string) => find(render(), (node) => node.props['data-testid'] === id);
  const input = () => control('daily-goal-input');
  function type(value: string) {
    event(input(), 'onChange', { target: { value } });
  }
  function blur() {
    event(input(), 'onBlur', { relatedTarget: null, currentTarget: { closest: () => null } });
  }
  function tab(value: string) {
    event(
      find(render(), (node) => String(node.type) === 'tabs-root'),
      'onValueChange',
      value,
    );
  }
  return {
    onPreview,
    onCommit,
    control,
    input,
    type,
    blur,
    tab,
    disable: () => {
      disabled = true;
    },
  };
}

describe('Plan B daily goal picker', () => {
  it.each([
    ['minutes', 500],
    ['reviews', 999],
  ] as const)('accepts any %s target and clamps on blur', (kind, max) => {
    const p = picker({ kind, target: 5 });
    let previous = 5;
    for (const [text, expected] of [
      ['1', 1],
      ['47', 47],
      [String(max), max],
      ['0', 1],
      ['-4', 1],
      [String(max + 1), max],
      ['12.8', 13],
    ] as const) {
      p.type(text);
      expect(p.onCommit).not.toHaveBeenCalled();
      p.blur();
      expect(p.input().props.value).toBe(String(expected));
      if (expected !== previous)
        expect(p.onCommit).toHaveBeenLastCalledWith({ kind, target: expected });
      else expect(p.onCommit).not.toHaveBeenCalled();
      previous = expected;
      p.onCommit.mockClear();
    }
  });

  it('keeps empty input editable, restores its value on blur, and commits Enter once', () => {
    const p = picker();
    p.type('');
    expect(p.input().props.value).toBe('');
    p.blur();
    expect(p.input().props.value).toBe('5');
    expect(p.onCommit).not.toHaveBeenCalled();
    p.type('45');
    const preventDefault = vi.fn();
    event(p.input(), 'onKeyDown', {
      key: 'Enter',
      preventDefault,
      currentTarget: { blur: p.blur },
    });
    p.blur();
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(p.onCommit).toHaveBeenCalledExactlyOnceWith({ kind: 'minutes', target: 45 });
  });

  it('previews each slider movement but saves only the final commit', () => {
    const p = picker();
    for (let target = 6; target <= 60; target++)
      event(p.control('daily-goal-slider'), 'onValueChange', goalSliderPosition(target, 'minutes'));
    expect(p.onPreview).toHaveBeenCalledTimes(55);
    expect(p.onCommit).not.toHaveBeenCalled();
    event(p.control('daily-goal-slider'), 'onValueCommitted', goalSliderPosition(60, 'minutes'));
    expect(p.onCommit).toHaveBeenCalledExactlyOnceWith({ kind: 'minutes', target: 60 });
    event(p.control('daily-goal-slider'), 'onValueCommitted', goalSliderPosition(60, 'minutes'));
    expect(p.onCommit).toHaveBeenCalledOnce();
  });

  it('changes whole goal units by keyboard and commits on key release', () => {
    const p = picker();
    const keyboard = (key: string) => ({
      key,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      shiftKey: false,
    });
    event(p.control('daily-goal-slider'), 'onKeyDownCapture', keyboard('ArrowRight'));
    expect(p.input().props.value).toBe('6');
    expect(p.onCommit).not.toHaveBeenCalled();
    event(p.control('daily-goal-slider'), 'onKeyUpCapture', keyboard('ArrowRight'));
    event(p.control('daily-goal-slider'), 'onKeyDownCapture', keyboard('ArrowRight'));
    event(p.control('daily-goal-slider'), 'onKeyUpCapture', keyboard('ArrowRight'));
    expect(p.input().props.value).toBe('7');
    expect(p.onCommit).toHaveBeenLastCalledWith({ kind: 'minutes', target: 7 });
  });

  it('defers input blur when focus moves to a tick, tab or slider', () => {
    const p = picker();
    p.type('45');
    event(p.control('daily-goal-picker'), 'onPointerDownCapture', {
      target: { closest: () => ({}) },
    });
    event(p.input(), 'onBlur', {
      relatedTarget: {},
      currentTarget: { closest: () => ({ contains: () => true }) },
    });
    expect(p.onCommit).not.toHaveBeenCalled();
    event(p.control('daily-goal-target-15'), 'onClick');
    expect(p.onCommit).toHaveBeenCalledExactlyOnceWith({ kind: 'minutes', target: 15 });
  });

  it('commits numeric input when keyboard focus moves to the slider', () => {
    const p = picker();
    p.type('45');
    p.blur();
    expect(p.onCommit).toHaveBeenCalledExactlyOnceWith({ kind: 'minutes', target: 45 });
  });

  it('avoids repeated preview notifications for an unchanged rounded slider target', () => {
    const p = picker();
    for (let i = 0; i < 20; i++)
      event(
        p.control('daily-goal-slider'),
        'onValueChange',
        goalSliderPosition(5, 'minutes') + i / 100,
      );
    expect(p.onPreview).not.toHaveBeenCalled();
    expect(p.onCommit).not.toHaveBeenCalled();
  });

  it('remembers each tab target and commits quick ticks', () => {
    const p = picker();
    p.type('45');
    p.blur();
    p.tab('reviews');
    expect(p.input().props.value).toBe('10');
    p.type('999');
    p.blur();
    p.tab('minutes');
    expect(p.input().props.value).toBe('45');
    p.tab('reviews');
    expect(p.input().props.value).toBe('999');
    event(p.control('daily-goal-target-100'), 'onClick');
    expect(p.onCommit).toHaveBeenLastCalledWith({ kind: 'reviews', target: 100 });
    expect(p.input().props.value).toBe('100');
  });

  it('blocks commits while a save is pending and shows the pace', () => {
    const p = picker();
    p.type('500');
    p.blur();
    expect(p.control('daily-goal-pace').props.children).toBe('editor.pace.intense');
    p.onCommit.mockClear();
    p.disable();
    event(p.control('daily-goal-slider'), 'onValueCommitted', 1000);
    event(p.control('daily-goal-target-15'), 'onClick');
    expect(p.input().props.disabled).toBe(true);
    expect(p.onCommit).not.toHaveBeenCalled();
  });
});
