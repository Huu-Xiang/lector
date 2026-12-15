import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ProseStyleSettings } from '@/lib/prose-style';

const hooks = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  effects: [] as (() => unknown)[],
}));
const store = vi.hoisted(() => ({
  settings: { global: {}, byLanguage: {} } as ProseStyleSettings,
  write: vi.fn(),
}));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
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
  useEffect: (effect: () => unknown) => {
    if (!hooks.effects.length) hooks.effects.push(effect);
  },
}));
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('@/utils/hooks', () => ({ useProseStyleSettings: () => store.settings }));
vi.mock('@/utils/prose-style-storage', () => ({
  writeProseStyleSettings: (value: ProseStyleSettings) => {
    store.settings = value;
    store.write(value);
  },
}));
import ReaderTypographyFab, {
  parseTypographyPosition,
  typographyBounds,
  typographyPoint,
  TYPOGRAPHY_POSITION_KEY,
} from './ReaderTypographyFab';
import { getLanguageConfig } from '@/lib/languages';

type ControlProps = {
  children?: ReactNode;
  id?: string;
  'data-testid'?: string;
  style: { left?: number };
  onClick: (event?: unknown) => void;
  onChange: (event: { target: { value: string } }) => void;
  onPointerDown: (event: ReturnType<typeof pointer>) => void;
  onPointerMove: (event: ReturnType<typeof pointer>) => void;
  onPointerUp: (event: ReturnType<typeof pointer>) => void;
  onPointerCancel: (event: ReturnType<typeof pointer>) => void;
};
type Node = ReactElement<ControlProps>;
function find(tree: ReactNode, predicate: (node: Node) => boolean): Node {
  if (Array.isArray(tree)) {
    for (const child of tree) {
      try {
        return find(child, predicate);
      } catch {}
    }
  } else if (isValidElement<ControlProps>(tree)) {
    if (predicate(tree)) return tree;
    return find(tree.props.children, predicate);
  }
  throw new Error('Missing control');
}
let tree: Node;
const changed = vi.fn();
const storage = new Map<string, string>();
function render() {
  hooks.cursor = 0;
  tree = ReaderTypographyFab({ pack: getLanguageConfig('de'), onChange: changed }) as Node;
  return tree;
}
function control(label: string) {
  return find(tree, (node) => node.props.children === label);
}
function fab() {
  return find(tree, (node) => node.props['data-testid'] === 'reader-typography-fab');
}
function pointer(x: number, y: number, id = 1) {
  return {
    clientX: x,
    clientY: y,
    pointerId: id,
    isPrimary: true,
    button: 0,
    currentTarget: { setPointerCapture: vi.fn() },
  };
}
beforeEach(() => {
  hooks.slots = [];
  hooks.effects = [];
  hooks.cursor = 0;
  storage.clear();
  store.settings = { global: {}, byLanguage: {} };
  store.write.mockClear();
  changed.mockClear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  vi.stubGlobal('window', {
    innerWidth: 1000,
    innerHeight: 800,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  render();
  hooks.effects[0]();
  render();
});
it('validates saved positions and clamps viewport geometry', () => {
  expect(parseTypographyPosition({ side: 'left', yRatio: 5 })).toEqual({ side: 'left', yRatio: 1 });
  expect(parseTypographyPosition({ side: 'right', yRatio: NaN })).toEqual({
    side: 'right',
    yRatio: 0.45,
  });
  expect(parseTypographyPosition(null).side).toBe('right');
  expect(typographyPoint({ side: 'right', yRatio: 1 }, { width: 390, height: 700 })).toEqual({
    x: 330,
    y: 492,
  });
  expect(typographyBounds({ width: 50, height: 150 }).bottom).toBe(72);
});
it('allows clicks below the drag threshold and suppresses clicks after a drag', () => {
  fab().props.onPointerDown(pointer(950, 300));
  fab().props.onPointerMove(pointer(953, 302));
  fab().props.onPointerUp(pointer(953, 302));
  const click = { detail: 1, preventDefault: vi.fn(), preventBaseUIHandler: vi.fn() };
  fab().props.onClick(click);
  expect(click.preventBaseUIHandler).not.toHaveBeenCalled();
  fab().props.onPointerDown(pointer(950, 300));
  fab().props.onPointerMove(pointer(100, 500));
  render();
  fab().props.onPointerUp(pointer(100, 500));
  render();
  fab().props.onClick(click);
  expect(click.preventBaseUIHandler).toHaveBeenCalledOnce();
  expect(JSON.parse(storage.get(TYPOGRAPHY_POSITION_KEY)!)).toMatchObject({ side: 'left' });
  expect(fab().props.style.left).toBe(12);
  expect(changed).not.toHaveBeenCalled();
});
it('keeps a drag classified after moving back and allows keyboard activation afterward', () => {
  fab().props.onPointerDown(pointer(950, 300));
  fab().props.onPointerMove(pointer(800, 300));
  fab().props.onPointerMove(pointer(950, 300));
  fab().props.onPointerUp(pointer(950, 300));
  render();
  const click = { detail: 1, preventDefault: vi.fn(), preventBaseUIHandler: vi.fn() };
  fab().props.onClick(click);
  expect(click.preventBaseUIHandler).toHaveBeenCalledOnce();
  click.preventBaseUIHandler.mockClear();
  click.detail = 0;
  fab().props.onClick(click);
  expect(click.preventBaseUIHandler).not.toHaveBeenCalled();
});
it('ignores unrelated pointers and cancels without saving', () => {
  fab().props.onPointerDown(pointer(950, 300));
  fab().props.onPointerMove(pointer(100, 500, 2));
  expect(storage.has(TYPOGRAPHY_POSITION_KEY)).toBe(false);
  fab().props.onPointerMove(pointer(100, 500));
  fab().props.onPointerCancel(pointer(100, 500));
  render();
  expect(storage.has(TYPOGRAPHY_POSITION_KEY)).toBe(false);
  expect(fab().props.style.left).toBe(940);
});
it('changes fonts and size live while preserving unrelated numeric preferences', () => {
  store.settings.global = { letterSpacing: 0.04 };
  render();
  control('Garamond').props.onClick();
  render();
  expect(changed).toHaveBeenLastCalledWith(
    expect.objectContaining({ fontFamily: 'garamond', letterSpacing: 0.04 }),
  );
  find(tree, (node) => node.props.id === 'reader-font-size').props.onChange({
    target: { value: '28' },
  });
  render();
  expect(store.settings.global).toEqual({
    fontFamily: 'garamond',
    fontSize: 28,
    letterSpacing: 0.04,
  });
  control('reset').props.onClick();
  render();
  expect(store.settings.global).toEqual({});
  expect(changed).toHaveBeenLastCalledWith(
    expect.objectContaining({ fontSize: 20, fontFamily: 'literata' }),
  );
});
it('edits and resets only this language without freezing other inherited fields', () => {
  store.settings = { global: { fontSize: 24 }, byLanguage: { ja: { fontFamily: 'inter' } } };
  render();
  control('thisLanguage').props.onClick();
  render();
  control('Inter').props.onClick();
  render();
  expect(store.settings.byLanguage.de).toEqual({ fontFamily: 'inter' });
  control('reset').props.onClick();
  render();
  expect(store.settings).toEqual({
    global: { fontSize: 24 },
    byLanguage: { ja: { fontFamily: 'inter' } },
  });
  expect(changed).toHaveBeenLastCalledWith(
    expect.objectContaining({ fontSize: 24, fontFamily: 'literata' }),
  );
});
it('keeps the panel usable with corrupted or unavailable position storage', () => {
  storage.set(TYPOGRAPHY_POSITION_KEY, '{');
  hooks.effects[0]();
  render();
  expect(fab().props.style.left).toBe(940);
  vi.stubGlobal('localStorage', {
    getItem: () => {
      throw new Error('denied');
    },
    setItem: () => {
      throw new Error('denied');
    },
  });
  expect(() => hooks.effects[0]()).not.toThrow();
  fab().props.onPointerDown(pointer(950, 300));
  fab().props.onPointerMove(pointer(10, 500));
  expect(() => fab().props.onPointerUp(pointer(10, 500))).not.toThrow();
});

it.each([
  ['airy', 'lineHeight', 2.4],
  ['700', 'fontWeight', 700],
  ['loose', 'paragraphSpacing', 1.8],
  ['wide', 'pageWidth', 'wide'],
  ['justify', 'textAlign', 'justify'],
  ['sage', 'paperTheme', 'sage'],
] as const)(
  'applies %s immediately through the shared store and callback',
  (label, field, value) => {
    control(label).props.onClick();
    expect(store.settings.global).toEqual({ [field]: value });
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ [field]: value }));
  },
);

it('detects a drag from the release position when the browser coalesces move events', () => {
  fab().props.onPointerDown(pointer(950, 300));
  fab().props.onPointerUp(pointer(100, 500));
  render();
  const click = { detail: 1, preventDefault: vi.fn(), preventBaseUIHandler: vi.fn() };
  fab().props.onClick(click);
  expect(click.preventBaseUIHandler).toHaveBeenCalledOnce();
  expect(JSON.parse(storage.get(TYPOGRAPHY_POSITION_KEY)!)).toMatchObject({ side: 'left' });
});
