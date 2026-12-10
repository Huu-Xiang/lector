import { afterEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  regular: false,
  ready: true,
  pathname: '/',
  effects: [] as (() => unknown)[],
  visible: vi.fn(),
  attribute: vi.fn(),
}));
vi.mock('react', () => ({
  useEffect: (effect: () => unknown) => state.effects.push(effect),
  useEffectEvent: (fn: unknown) => fn,
  useMemo: (fn: () => unknown) => fn(),
  useState: (initial: unknown) => [typeof initial === 'function' ? initial() : initial, vi.fn()],
}));
vi.mock('@/lib/app-navigation', () => ({
  useAppPathname: () => state.pathname,
  useAppRouter: () => ({ prefetch: vi.fn() }),
}));
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('@/lib/native-app', () => ({
  hasNativeTabBar: () => state.ready,
  setNativeTabBarVisible: state.visible,
}));
vi.mock('./ipad-layout', () => ({ useRegularNativeWindow: () => state.regular }));
vi.mock('./use-tab-preference', () => ({ useTabPreference: () => ['none'] }));
vi.mock('@/components/NavHeader/useReviewReady', () => ({ useReviewReady: () => 0 }));
import NativeTabBarSync from './NativeTabBarSync';

afterEach(() => vi.unstubAllGlobals());
it.each([375, 500, 767, 768, 820, 1024, 1180])(
  'updates the actual native tab-bar visibility at width %s',
  (width) => {
    state.regular = width >= 768;
    state.ready = true;
    state.pathname = '/';
    state.effects = [];
    state.visible.mockClear();
    state.attribute.mockClear();
    vi.stubGlobal('document', {
      getElementById: () => null,
      documentElement: { toggleAttribute: state.attribute },
    });
    NativeTabBarSync();
    state.effects.at(-1)!();
    expect(state.visible).toHaveBeenCalledWith(width < 768);
    expect(state.attribute).toHaveBeenCalledWith('data-native-tabbar-hidden', width >= 768);
  },
);

it('keeps the native bar hidden on reader and auth routes at compact widths', () => {
  state.regular = false;
  state.ready = true;
  vi.stubGlobal('document', {
    getElementById: () => null,
    documentElement: { toggleAttribute: state.attribute },
  });
  for (const route of ['/read/example', '/login', '/register']) {
    state.pathname = route;
    state.effects = [];
    state.visible.mockClear();
    NativeTabBarSync();
    state.effects.at(-1)!();
    expect(state.visible).toHaveBeenCalledWith(false);
  }
});
