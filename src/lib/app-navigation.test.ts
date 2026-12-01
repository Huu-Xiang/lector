import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  appHref,
  canonicalAppPath,
  localAppHref,
  nativeReturnPath,
  resolvedLocalParams,
} from './app-routes';
afterEach(() => vi.unstubAllGlobals());
describe('finite iOS navigation', () => {
  it('encodes arbitrary IDs once and preserves reader coordinates', () => {
    expect(localAppHref('/read/new%26id?jump=1&segment=4#word-2')).toBe(
      '/read/view/?jump=1&segment=4&bookId=new%26id#word-2',
    );
    expect(localAppHref('/collection/new-id?sort=recent')).toBe(
      '/collection/view/?sort=recent&id=new-id',
    );
    expect(localAppHref('/read/view/?bookId=a%2520b')).toBe('/read/view/?bookId=a%2520b');
    expect(canonicalAppPath('/read/view/', '?bookId=second')).toBe('/read/second');
  });
  it('changes only the finite params for consecutive IDs, reload and history', () => {
    for (const id of ['one', 'two', 'one']) {
      const href = localAppHref(`/read/${id}`)!;
      expect(localAppHref(href)).toBe(href);
      expect(canonicalAppPath('/read/view/', new URL(href, 'https://local.invalid').search)).toBe(
        `/read/${id}`,
      );
    }
  });
  it.each([
    '/read/view',
    '/collection/view?id=',
    '/read/view?bookId=a&bookId=b',
    '//evil.test/read/a',
    'https://evil.test',
    '/\\evil.test',
    '/read/%2Fsecret',
    '/read/%00',
    '/read/%GG',
    '/read/../x',
    '/unknown',
    '/vocab-test/de',
    '/vocab-test?language=ru',
  ])('rejects invalid destination %s', (href) => expect(localAppHref(href)).toBeNull());
  it('hosts SEO and purchase routes outside the local bundle', () => {
    expect(localAppHref('/books/en/princess')).toBe('https://readfox.app/books/en/princess');
    expect(localAppHref('/subscribe')).toBe('https://readfox.app/subscribe');
    expect(localAppHref('/vocab-test/fr?resume=1')).toBe('/vocab-test/?resume=1&language=fr');
  });
  it('preserves web and remote-shell hrefs exactly', () => {
    expect(appHref('/read/unbuilt?x=1#word')).toBe('/read/unbuilt?x=1#word');
    vi.stubGlobal('window', {
      location: { protocol: 'https:', hostname: 'readfox.app' },
      __ENV__: { IOS_LOCAL_BUNDLE: '1' },
    });
    expect(appHref('/collection/a')).toBe('/collection/a');
  });
});

it('only keeps local post-auth return routes', () => {
  expect(nativeReturnPath('/read/unseen?segment=2#word')).toBe(
    '/read/view/?segment=2&bookId=unseen#word',
  );
  for (const value of ['/login', '/register?next=/login', '/books/en/a', 'https://evil.test'])
    expect(nativeReturnPath(value)).toBeNull();
});

it('keeps params promises stable across Suspense retries and two visited IDs', async () => {
  const first = resolvedLocalParams('one');
  const second = resolvedLocalParams('two');
  expect(resolvedLocalParams('one')).toBe(first);
  expect(resolvedLocalParams('two')).toBe(second);
  expect(await first).toEqual({ id: 'one', bookId: 'one' });
  expect(await second).toEqual({ id: 'two', bookId: 'two' });
});
