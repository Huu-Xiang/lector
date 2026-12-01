import { isLocalNative } from './native-session';

export const LOCAL_ROUTES = [
  '/',
  '/discover',
  '/me',
  '/stats',
  '/vocab',
  '/practice',
  '/journal',
  '/settings',
  '/feedback',
  '/share',
  '/setup',
  '/claim-book',
  '/welcome',
  '/login',
  '/register',
  '/reset-password',
  '/two-factor',
  '/recovery',
  '/starter',
  '/vocab-test',
  '/vocab-test/history',
  '/collection/view',
  '/read/view',
] as const;
const HOSTED =
  /^\/(?:books|privacy|terms|refunds|about|pricing|subscribe|checkout|admin|app-auth)(?:\/|$)/;
const BASE = 'https://local.readfox.invalid';

export function localAppHref(value: string): string | null {
  if (!value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u0020]/.test(value))
    return null;
  try {
    const url = new URL(value, BASE);
    if (url.origin !== BASE || /%(?![0-9a-f]{2})/i.test(value)) return null;
    let path = url.pathname.replace(/\/$/, '') || '/';
    if (HOSTED.test(path)) return `https://readfox.app${url.pathname}${url.search}${url.hash}`;
    const match = /^\/(collection|read)\/([^/]+)$/.exec(path);
    if (match) {
      const key = match[1] === 'read' ? 'bookId' : 'id';
      if (match[2] !== 'view') {
        const id = decodeURIComponent(match[2]);
        if (!validLocalId(id)) return null;
        url.searchParams.set(key, id);
      }
      if (url.searchParams.getAll(key).length !== 1 || !validLocalId(url.searchParams.get(key)))
        return null;
      path = `/${match[1]}/view`;
    }
    const vocab = /^\/vocab-test\/(en|fr|es)$/.exec(path);
    if (vocab) {
      path = '/vocab-test';
      url.searchParams.set('language', vocab[1]);
    }
    if (
      path === '/vocab-test' &&
      (url.searchParams.getAll('language').length > 1 ||
        (url.searchParams.has('language') &&
          !['en', 'fr', 'es'].includes(url.searchParams.get('language')!)))
    )
      return null;
    if (!(LOCAL_ROUTES as readonly string[]).includes(path)) return null;
    return `${path === '/' ? '/' : path + '/'}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}
export function validLocalId(id: string | null): id is string {
  return !!id && id.length <= 512 && !/[\/\\\u0000-\u0020]/.test(id) && id !== '.' && id !== '..';
}
export function canonicalAppPath(pathname: string, search: string): string {
  const match = /^\/(collection|read)\/view\/?$/.exec(pathname);
  if (!match) return pathname.replace(/\/$/, '') || '/';
  const key = match[1] === 'read' ? 'bookId' : 'id';
  const params = new URLSearchParams(search);
  const id = params.get(key);
  return params.getAll(key).length === 1 && validLocalId(id)
    ? `/${match[1]}/${encodeURIComponent(id)}`
    : pathname;
}
export function appHref(value: string): string {
  return isLocalNative() ? (localAppHref(value) ?? '/recovery/') : value;
}
export function hardNavigate(value: string, replace = false): void {
  const href = appHref(value);
  if (isLocalNative() && /^https:/.test(href)) {
    window.open(href, '_blank', 'noopener,noreferrer');
    return;
  }
  window.location[replace ? 'replace' : 'assign'](href);
}

export function nativeReturnPath(value: string | null): string | null {
  if (!value) return null;
  const href = localAppHref(value);
  if (
    !href ||
    !href.startsWith('/') ||
    /^\/(?:login|register|reset-password|two-factor|welcome|recovery)(?:\/|\?|$)/.test(href)
  )
    return null;
  return href;
}

const routeParams = new Map<string, Promise<{ id: string; bookId: string }>>();
export function resolvedLocalParams(id: string): Promise<{ id: string; bookId: string }> {
  let params = routeParams.get(id);
  if (!params) {
    params = Promise.resolve({ id, bookId: id });
    routeParams.set(id, params);
  }
  return params;
}
