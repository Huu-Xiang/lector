import { afterEach, describe, expect, it, vi } from 'vitest';
import { iosAppearance, useRegularNativeWindow } from './ipad-layout';

describe('iOS navigation appearance', () => {
  it.each([
    ['Mozilla/5.0 (iPad; CPU OS 17_7 like Mac OS X) ReadfoxApp/1', 'classic'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) ReadfoxApp/1', 'modern'],
    ['Mozilla/5.0 (iPad; CPU OS 26_3 like Mac OS X) ReadfoxApp/1', 'glass'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.6 ReadfoxApp/1', 'modern'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ReadfoxApp/1 ReadfoxOS/26', 'glass'],
    ['Mozilla/5.0 (iPad; CPU OS 18_6 like Mac OS X) ReadfoxApp/1 ReadfoxOS/27', 'glass'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ReadfoxApp/1', 'classic'],
  ] as const)('matches %s to %s', (agent, expected) => {
    const appearance = iosAppearance(agent);
    expect(appearance).toBe(expected);
  });
});

const state = vi.hoisted(() => ({ native: true, width: 375 }));
vi.mock('@/lib/native-app', () => ({ isNativeApp: () => state.native }));
vi.mock('react', () => ({
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => boolean) => snapshot(),
}));
afterEach(() => vi.unstubAllGlobals());

it.each([375, 500, 767, 768, 820, 1024, 1180])(
  'selects sidebar navigation only for native windows >=768px (%s)',
  (width) => {
    state.width = width;
    vi.stubGlobal('window', {
      matchMedia: (query: string) => {
        expect(query).toBe('(min-width: 768px)');
        return { matches: state.width >= 768 };
      },
    });
    state.native = true;
    expect(useRegularNativeWindow()).toBe(width >= 768);
    state.native = false;
    expect(useRegularNativeWindow()).toBe(false);
  },
);
