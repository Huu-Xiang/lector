import { describe, expect, it } from 'vitest';
import {
  coversTabBar,
  hasOwnHeader,
  nativeTabs,
  parseOptionalTab,
  selectedNativeTab,
} from './tab-bar';

function element(opts: { hiddenAncestor?: boolean; rendered?: boolean }) {
  return {
    closest: () => (opts.hiddenAncestor ? {} : null),
    getClientRects: () => ({ length: opts.rendered === false ? 0 : 1 }),
  };
}

function root(...elements: ReturnType<typeof element>[]) {
  return { querySelectorAll: () => elements } as unknown as ParentNode;
}

describe('coversTabBar', () => {
  it('is true while a dialog is shown', () => {
    expect(coversTabBar(root(element({})))).toBe(true);
  });

  it('ignores closed sheets and dialogs that are not rendered', () => {
    expect(coversTabBar(root())).toBe(false);
    expect(coversTabBar(root(element({ hiddenAncestor: true })))).toBe(false);
    expect(coversTabBar(root(element({ rendered: false })))).toBe(false);
  });
});

describe('nativeTabs', () => {
  it('defaults to four tabs with Me last on iPhone', () => {
    expect(nativeTabs(parseOptionalTab(null)).map((tab) => tab.href)).toEqual([
      '/',
      '/discover',
      '/stats',
      '/me',
    ]);
    expect(nativeTabs('none')[1]).toEqual({
      href: '/discover',
      labelKey: 'discover',
      icon: 'safari',
    });
    expect(selectedNativeTab('/discover', 'none')).toBe('/discover');
    expect(nativeTabs('practice')).toHaveLength(5);
    expect(parseOptionalTab('unexpected')).toBe('none');
  });

  it('defaults to Practice on iPad and respects an explicit choice', () => {
    expect(nativeTabs(parseOptionalTab(null, 'practice')).map((tab) => tab.href)).toEqual([
      '/',
      '/discover',
      '/stats',
      '/practice',
      '/me',
    ]);
    expect(parseOptionalTab('none', 'practice')).toBe('none');
    expect(parseOptionalTab('journal', 'practice')).toBe('journal');
  });

  it('adds one shortcut without losing access to the other pages under Me', () => {
    expect(nativeTabs('journal').map((tab) => tab.href)).toEqual([
      '/',
      '/discover',
      '/stats',
      '/journal',
      '/me',
    ]);
    expect(selectedNativeTab('/journal', 'journal')).toBe('/journal');
    expect(selectedNativeTab('/journal', 'practice')).toBe('/me');
    expect(selectedNativeTab('/stats', 'none')).toBe('/stats');
    expect(parseOptionalTab('stats')).toBe('none');
    expect(selectedNativeTab('/practice', 'none')).toBe('/me');
    expect(selectedNativeTab('/vocab', 'none')).toBe('/me');
    expect(selectedNativeTab('/vocab-test', 'none')).toBe('/me');
    expect(selectedNativeTab('/vocab-test/history', 'none')).toBe('/me');
    expect(selectedNativeTab('/collection/book', 'none')).toBe('/');
    expect(selectedNativeTab('/settings', 'none')).toBe('/me');
    expect(selectedNativeTab('/read/book', 'none')).toBeNull();
  });
});

describe('hasOwnHeader', () => {
  it('is true for the reader only', () => {
    expect(hasOwnHeader('/read/abc')).toBe(true);
    expect(hasOwnHeader('/')).toBe(false);
    expect(hasOwnHeader('/discover')).toBe(false);
    expect(hasOwnHeader('/practice')).toBe(false);
  });
});
