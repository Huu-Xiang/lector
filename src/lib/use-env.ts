'use client';

/**
 * Hydration-safe reads of the runtime browser config (#218). window.__ENV__
 * is invisible to SSR, so components can't branch on it during the first
 * render. useSyncExternalStore gives the exact semantics needed with no
 * setState-in-effect: the server snapshot renders first (both sides
 * identical), then React swaps in the client snapshot right after hydration.
 * The value never changes within a page's lifetime, so subscribe is a no-op.
 */
import { useSyncExternalStore } from 'react';
import { lectorMode, type LectorMode } from './api-base';

const subscribe = () => () => {};

export function useLectorMode(): LectorMode | 'unknown' {
  return useSyncExternalStore(subscribe, lectorMode, () => 'unknown' as const);
}

export function useGithubLogin(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.__ENV__?.GITHUB_LOGIN === '1',
    () => false,
  );
}

export function useInviteRequired(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.__ENV__?.INVITE_REQUIRED === '1',
    () => false,
  );
}

export function useOidcLogin(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.__ENV__?.OIDC_LOGIN === '1',
    () => false,
  );
}

export function useAppleLogin(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.__ENV__?.APPLE_LOGIN === '1',
    () => false,
  );
}

export function useReadfoxBeta(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.__ENV__?.READFOX_BETA_CONSUMER === '1',
    () => false,
  );
}

export function useYouTubeImportPending(): boolean {
  return useSyncExternalStore(
    subscribe,
    () =>
      window.__ENV__?.YOUTUBE_IMPORT_PENDING === '1' ||
      window.__ENV__?.READFOX_BETA_CONSUMER === '1',
    () => false,
  );
}

/** Button label for the BYO OIDC provider; a lone snapshot per render. */
export function useOidcProviderName(): string {
  return useSyncExternalStore(
    subscribe,
    () => window.__ENV__?.OIDC_PROVIDER_NAME || 'SSO',
    () => 'SSO',
  );
}

/** Raw `SETUP_READY_LANGUAGES`; empty means every language is offered. */
export function useReadyLanguagesSetting(): string {
  return useSyncExternalStore(
    subscribe,
    () => window.__ENV__?.SETUP_READY_LANGUAGES || '',
    () => '',
  );
}

/** True while card and PayPal payments are in development; only RMB payments are offered. */
export function useCardPaymentsPending(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.__ENV__?.CARD_PAYMENTS_PENDING === '1',
    () => false,
  );
}
