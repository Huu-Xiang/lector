import {
  isLocalShell,
  isLocalNative,
  nativeIssuer,
  nativeFetch,
  NativeSessionError,
  nativeGeneration,
} from './native-session';
/**
 * Resolves the base URL of the Hono API and wraps `fetch` for it.
 *
 * The browser talks to the Hono API directly — the Next.js `/api/*` proxy was
 * removed (#188). The API origin is configured at *runtime*, not baked at build:
 *
 *   - In the browser it's read from `window.__ENV__.API_URL`, injected by a tiny
 *     `/__env.js` that `docker-entrypoint.sh` writes from the `API_URL` env var
 *     when the container starts. (NEXT_PUBLIC_* can't carry this: it's inlined at
 *     build time, so it can't be set per-deployment on a prebuilt image.)
 *   - On the server (SSR / build / tests — no `window`) it's read from
 *     `process.env.API_URL`.
 *
 * Both fall back to http://localhost:3457 (the dev / docker-compose default) so
 * local `next dev` and the e2e suite need no configuration. A remote deployment
 * MUST set `API_URL` to the origin the browser uses to reach the API
 * (e.g. http://lector.my-tailnet.ts.net:3457), or browser calls fall back to the
 * user's own localhost and fail.
 */

import { interceptPlanLimit } from './plan-limits';
import { authHref, sanitizeAuthReturnPath } from './auth-return';
import { isNativeApp } from './native-app';
import { setOfflineUser } from './offline/identity';
import { parsePublicLocalePath } from './public-locale';

declare global {
  interface Window {
    __ENV__?: {
      API_URL?: string;
      IOS_LOCAL_BUNDLE?: string;
      /** Sentry DSN for the browser SDK (public by design — the DSN is meant to
       *  ship in client code). Injected at runtime like API_URL so a prebuilt
       *  image can be pointed at a project without a rebuild; read by
       *  src/instrumentation-client.ts. */
      SENTRY_DSN?: string;
      /** Deployment label shared by browser/API/server Sentry events. */
      SENTRY_ENVIRONMENT?: string;
      LECTOR_MODE?: string;
      /** Where a locked cloud account is sent to check out (#224): the
       *  marketing site's approved-domain checkout page, e.g.
       *  https://lector.dev/checkout. app.lector.dev is not a Paddle-approved
       *  checkout domain, so the overlay can't open in-app. */
      CHECKOUT_URL?: string;
      /** Paddle client-side token for the /checkout page. */
      PADDLE_CLIENT_TOKEN?: string;
      /** 'sandbox' for Paddle's test environment. */
      PADDLE_ENV?: string;
      /** Cloudflare Turnstile site key — presence turns the widget on (#218). */
      TURNSTILE_SITE_KEY?: string;
      /** '1' when the API has GitHub OAuth configured — shows the button (#218). */
      GITHUB_LOGIN?: string;
      INVITE_REQUIRED?: string;
      /** '1' when the API has a BYO OIDC provider configured (#218). */
      OIDC_LOGIN?: string;
      /** '1' when the API has Sign in with Apple configured. */
      APPLE_LOGIN?: string;
      READFOX_BETA_CONSUMER?: string;
      YOUTUBE_IMPORT_PENDING?: string;
      /** Label for the OIDC sign-in button (e.g. "Authentik"); default "SSO". */
      OIDC_PROVIDER_NAME?: string;
      /** Comma-separated language codes that setup offers; unset offers every language. */
      SETUP_READY_LANGUAGES?: string;
      /** '1' while card payments are in development: card checkout is hidden and a notice shows. */
      CARD_PAYMENTS_PENDING?: string;
    };
  }
}

const DEFAULT_API_URL = 'http://localhost:3457';

export type LectorMode = 'selfhost' | 'cloud';

export const LAST_MODE_STORAGE_KEY = 'readfox-last-mode';

/**
 * Deployment mode (#242): 'selfhost' (the default, today's app) or 'cloud'
 * (the future managed offering). Injected the same way as API_URL —
 * `/__env.js` in a container, `process.env` on the server.
 *
 * Kept pure (no writes on read). ServiceWorkerRegistrar persists the verified
 * online mode under LAST_MODE_STORAGE_KEY so a previously-cloud origin never
 * fails open to 'selfhost' when `/__env.js` is unreachable while offline.
 */
export function lectorMode(): LectorMode {
  if (isLocalShell()) return 'cloud';
  if (typeof window === 'undefined') {
    return process.env.LECTOR_MODE === 'cloud' ? 'cloud' : 'selfhost';
  }
  const raw = window.__ENV__?.LECTOR_MODE;
  if (raw === 'cloud' || raw === 'selfhost') return raw;
  try {
    if (window.localStorage.getItem(LAST_MODE_STORAGE_KEY) === 'cloud') {
      return 'cloud';
    }
  } catch {
    // ignore storage errors
  }
  return 'selfhost';
}

export function apiBase(): string {
  if (isLocalShell()) return nativeIssuer();
  const configured = typeof window === 'undefined' ? process.env.API_URL : window.__ENV__?.API_URL;
  return (configured || DEFAULT_API_URL).replace(/\/+$/, '');
}

/**
 * The marketing-site checkout URL (#224), read at runtime like API_URL. Empty
 * when unset — the /subscribe screen treats that as "checkout unavailable"
 * (dev and the e2e billing server run without it). Trailing slash trimmed so
 * `${checkoutUrl()}?_ptxn=…` is well-formed.
 */
export function checkoutUrl(): string {
  const configured =
    typeof window === 'undefined' ? process.env.CHECKOUT_URL : window.__ENV__?.CHECKOUT_URL;
  return (configured || '').replace(/\/+$/, '');
}

/** Routes that must render without a session (and without app chrome). #218
 * /two-factor is mid-sign-in: the password step set a challenge cookie but
 * the session only exists once the code verifies. */
export const AUTH_ROUTES = [
  '/login',
  '/welcome',
  '/app-auth',
  '/beta-login',
  '/register',
  '/reset-password',
  '/two-factor',
  '/privacy',
  '/terms',
  '/refunds',
  '/about',
  '/landing',
  '/pricing',
  '/checkout',
  '/books',
  '/vocab-test',
  '/alternatives',
] as const;

/** Caddy serves /landing at "/" to visitors without a session cookie; the page carries this id. */
export const LANDING_ROOT_ID = 'readfox-landing';

export function isAuthRoute(pathname: string): boolean {
  const localizedPublic = parsePublicLocalePath(pathname);
  if (localizedPublic) return true;
  if (
    pathname === '/' &&
    typeof document !== 'undefined' &&
    document.getElementById(LANDING_ROOT_ID)
  )
    return true;
  return AUTH_ROUTES.some((r) => pathname === r || pathname.startsWith(`${r}/`));
}

/** Where a cloud account without an active subscription lands (#224). */
export const BILLING_ROUTE = '/subscribe';

/** First-run setup: needs a session but shows no app chrome. */
export const SETUP_ROUTE = '/setup';

/**
 * Chrome-free routes: the pre-session auth pages, /subscribe and /setup. NavHeader,
 * SetupGuard, and ChatWidget key off this (a locked account must see nothing
 * app-shaped); AuthGuard deliberately keeps isAuthRoute — /subscribe still
 * requires a session.
 */
export function isBareRoute(pathname: string): boolean {
  return isAuthRoute(pathname) || pathname === BILLING_ROUTE || pathname === SETUP_ROUTE;
}

export function isSessionChromeRoute(pathname: string): boolean {
  return !isBareRoute(pathname) || pathname === '/vocab-test' || pathname === '/vocab-test/history';
}

let bouncedToLogin = false;

/**
 * Idempotent hard redirect to /login (#218). Both the 401 handler below and
 * AuthGuard funnel through this ONE mechanism: mixing a hard
 * `location.assign` with a concurrent soft `router.replace` aborts whichever
 * navigation loses the race (net::ERR_ABORTED), and several components can
 * observe "no session" in the same tick. First caller wins; the rest no-op.
 * Hard (not soft) so every in-memory state and cache resets with the session.
 */
export function bounceToLogin(): void {
  if (bouncedToLogin || typeof window === 'undefined') return;
  if (isAuthRoute(window.location.pathname)) return;
  bouncedToLogin = true;
  setOfflineUser(null);
  const returnPath = sanitizeAuthReturnPath(`${window.location.pathname}${window.location.search}`);
  const target = authHref(isNativeApp() ? '/welcome' : '/login', returnPath);
  const cleanup = Promise.allSettled([
    import('./bootstrap').then((m) => m.resetBootstrapCache()),
    import('./sign-out').then((m) => m.forgetLocalData({ preserveOfflineFiles: isLocalNative() })),
  ]);
  const deadline = new Promise<void>((resolve) => setTimeout(resolve, 250));
  void Promise.race([cleanup, deadline]).finally(() => {
    window.location.replace(target);
  });
}

let bouncedToSubscribe = false;

/**
 * bounceToLogin's billing twin (#224): the idempotent hard redirect for
 * 402 `subscription_required`. BillingGuard and the apiFetch handler below
 * both funnel through it; already being on /subscribe no-ops (that page's
 * own status fetch is billing-exempt, so it can never loop).
 */
export function bounceToSubscribe(): void {
  if (bouncedToSubscribe || typeof window === 'undefined') return;
  // The app never sends a buyer to /subscribe; BillingGuard shows a notice at the root.
  if (isNativeApp()) {
    if (window.location.pathname !== '/') window.location.replace('/');
    return;
  }
  if (window.location.pathname === BILLING_ROUTE || isAuthRoute(window.location.pathname)) return;
  bouncedToSubscribe = true;
  window.location.replace(BILLING_ROUTE);
}

type AiRequestGuard = (path: string, method: string | undefined) => Promise<boolean>;
let aiRequestGuard: AiRequestGuard | null = null;

/** AiDataNotice installs this in the iPhone app; a false result blocks the call. */
export function registerAiRequestGuard(guard: AiRequestGuard | null): void {
  aiRequestGuard = guard;
}

/** True where a consent notice gates AI calls, so background AI calls must not start. */
export function hasAiRequestGuard(): boolean {
  return aiRequestGuard !== null;
}

/** Absolute URL for an API path (e.g. `apiUrl('/api/vocab')`). */
export function apiUrl(path: string): string {
  const suffix = path.startsWith('/') ? path : `/${path}`;
  return `${apiBase()}${suffix}`;
}

export type ApiFetchInit = RequestInit & {
  /** Background writes the user did not ask for: a 429 plan_limit shows no upsell prompt. */
  silentPlanLimit?: boolean;
  /** Optional services with a local fallback can handle a 402 without leaving the page. */
  silentSubscriptionRequired?: boolean;
};

/**
 * `fetch` against the Hono API — prepends the base URL.
 *
 * If the API is unreachable (down, restarting, connection refused, or a CORS
 * failure), `fetch` rejects. The old Next.js proxy instead returned a parseable
 * JSON 502, so callers doing `(await apiFetch(...)).json()` never threw. We keep
 * that contract here — catch the rejection and return the same synthetic 502 —
 * so removing the proxy doesn't turn a transient API outage into unhandled
 * promise rejections across the (largely try/catch-free) data layer.
 *
 * Cloud mode (#218): session cookies must ride every call, so credentials are
 * included — but ONLY in cloud. Selfhost CORS answers `*`, which the browser
 * rejects for credentialed requests; forcing `include` there would break every
 * cross-origin selfhost deployment. A 401 in cloud means no/expired session:
 * bounce to /login (hard navigation, so all in-flight state resets).
 */
export async function apiFetch(path: string, apiInit?: ApiFetchInit): Promise<Response> {
  const { silentPlanLimit, silentSubscriptionRequired, ...init } = apiInit ?? {};
  const epoch = isLocalNative() ? nativeGeneration() : null;
  if (aiRequestGuard && !(await aiRequestGuard(path, init.method))) {
    return new Response(JSON.stringify({ error: 'ai_notice_declined' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (epoch !== null && epoch !== nativeGeneration())
    throw new DOMException('Session changed', 'AbortError');
  const cloud = lectorMode() === 'cloud';
  try {
    // Cloud sessions are cookies (#218/#220). Same-origin (the prod path-split
    // deploy) sends them regardless; cross-origin (dev: UI :3456 → API :3467)
    // only sends them with explicit credentials, paired with the API's
    // pinned-origin CORS. Selfhost keeps fetch defaults — its wide-open CORS
    // is credential-less by design.
    const credentials = init.credentials ?? (cloud ? 'include' : undefined);
    const res = isLocalShell()
      ? await nativeFetch(path, init)
      : await fetch(apiUrl(path), { ...init, credentials });
    if (
      cloud &&
      res.status === 401 &&
      (!isLocalNative() || res.headers.get('X-Readfox-Session-Rejected') === '1')
    ) {
      bounceToLogin();
    }
    // 402 = authenticated but not subscribed (#224) — the billing gate's
    // signal. Same hard-navigation reasoning as the 401 bounce.
    if (cloud && res.status === 402 && !silentSubscriptionRequired) {
      bounceToSubscribe();
    }
    // 429 plan_limit (#222) = subscribed but over a plan allowance — a soft
    // upsell prompt, never a redirect. Centralized here so every surface
    // (reader, journal, practice, imports) gets the graceful UX for free;
    // the response still flows to the caller.
    if (res.status === 429 && !silentPlanLimit) {
      interceptPlanLimit(res);
    }
    return res;
  } catch (error) {
    if (init.signal?.aborted || (error instanceof DOMException && error.name === 'AbortError'))
      throw error;
    if (isLocalNative() && error instanceof NativeSessionError && error.terminal) {
      bounceToLogin();
      return new Response(JSON.stringify({ error: 'Authentication required' }), { status: 401 });
    }
    return new Response(
      JSON.stringify({ error: 'The API is currently unavailable. Please try again in a moment.' }),
      { status: 502, headers: { 'Content-Type': 'application/json' } },
    );
  }
}
