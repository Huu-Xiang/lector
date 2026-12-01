import { setOfflineUser } from './offline/identity';

export function isLocalShell(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.location?.protocol === 'capacitor:' &&
    window.location.hostname === 'localhost' &&
    !window.location.port
  );
}
export function isLocalNative(): boolean {
  return isLocalShell() && window.__ENV__?.IOS_LOCAL_BUNDLE === '1';
}
export function nativeIssuer(): string {
  const issuer = window.__ENV__?.API_URL;
  if (
    !isLocalNative() ||
    !['https://readfox.app', 'https://test.readfox.app'].includes(issuer ?? '')
  )
    throw new Error('Invalid local API configuration');
  return issuer!;
}
export class NativeSessionError extends Error {
  constructor(public terminal: boolean) {
    super(terminal ? 'authentication_required' : 'authentication_unavailable');
  }
}
export interface NativeAccess {
  issuer: string;
  accessToken: string;
  accessExpiresAt: number;
}
export interface AccountProfile {
  user: {
    id: string;
    name: string;
    email: string;
    emailVerified: boolean;
    createdAt: string;
    twoFactorEnabled?: boolean;
  };
  session: { id: string; userId: string };
}
export interface NativeAccountState {
  data: AccountProfile | null;
  isPending: boolean;
  error: { status: number; message: string } | null;
}
const listeners = new Set<() => void>();
let generation = 0;
let access: NativeAccess | null = null;
let pending: Promise<NativeAccess> | null = null;
let profilePending: Promise<NativeAccountState> | null = null;
let state: NativeAccountState = { data: null, isPending: true, error: null };
export const nativeGeneration = () => generation;
export const nativeAccountSnapshot = () => state;
export const subscribeNativeAccount = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
function publish(value: NativeAccountState) {
  state = value;
  listeners.forEach((fn) => fn());
}
function bridge() {
  nativeIssuer();
  const plugin = window.Capacitor?.Plugins?.NativeCredentials;
  if (!plugin?.access || !plugin.authenticate || !plugin.clear) throw new NativeSessionError(false);
  return plugin;
}
export function invalidateNativeSession(): void {
  generation++;
  access = null;
  pending = null;
  profilePending = null;
  setOfflineUser(null);
  publish({ data: null, isPending: false, error: null });
}
export function nativeAccess(force = false): Promise<NativeAccess> {
  if (!force && access && access.accessExpiresAt > Date.now() + 30_000)
    return Promise.resolve(access);
  if (pending) return pending;
  const epoch = generation;
  const request = (async () => {
    try {
      const result = await bridge().access({ force });
      const value = result as NativeAccess | null;
      if (epoch !== generation) throw new NativeSessionError(false);
      if (
        !value ||
        value.issuer !== nativeIssuer() ||
        !/^rfna_[a-f0-9]{64}$/.test(value.accessToken) ||
        !Number.isFinite(value.accessExpiresAt)
      )
        throw new NativeSessionError(true);
      access = value;
      return value;
    } catch (error) {
      if (epoch !== generation) throw new NativeSessionError(false);
      const terminal =
        error instanceof NativeSessionError
          ? error.terminal
          : (error as { code?: string })?.code === 'authentication_required';
      if (terminal) {
        invalidateNativeSession();
        void bridge()
          .clear()
          .catch(() => {});
      }
      throw new NativeSessionError(terminal);
    } finally {
      if (epoch === generation) pending = null;
    }
  })();
  pending = request;
  return request;
}
export async function nativeFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const issuer = nativeIssuer();
  if (!/^\/api\//.test(path) || path.includes('\\') || new URL(path, issuer).origin !== issuer)
    throw new Error('Invalid native destination');
  const headers = new Headers(init.headers);
  if (headers.has('Authorization')) throw new Error('Conflicting native authorization');
  const epoch = generation;
  const send = async (force = false) => {
    const credential = await nativeAccess(force);
    if (epoch !== generation) throw new DOMException('Session changed', 'AbortError');
    init.signal?.throwIfAborted();
    headers.set('Authorization', `Bearer ${credential.accessToken}`);
    const response = await fetch(issuer + path, {
      ...init,
      headers,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
    });
    if (epoch !== generation) throw new DOMException('Session changed', 'AbortError');
    return response;
  };
  let response = await send();
  if (
    response.status === 401 &&
    response.headers.get('X-Readfox-Access-Expired') === '1' &&
    !(init.body instanceof ReadableStream)
  )
    response = await send(true);
  if (response.status === 401 && response.headers.get('X-Readfox-Session-Rejected') === '1') {
    invalidateNativeSession();
    void bridge()
      .clear()
      .catch(() => {});
  }
  return response;
}
export function getNativeAccountSession(): Promise<NativeAccountState> {
  if (profilePending) return profilePending;
  const epoch = generation;
  const request = (async () => {
    try {
      const response = await nativeFetch('/api/native-session');
      if (!response.ok)
        throw new NativeSessionError(
          response.status === 401 && response.headers.get('X-Readfox-Session-Rejected') === '1',
        );
      const data = (await response.json()) as AccountProfile;
      if (!data.user?.id || !data.session?.id) throw new NativeSessionError(false);
      if (epoch === generation) publish({ data, isPending: false, error: null });
    } catch (error) {
      if (epoch === generation)
        publish({
          ...state,
          isPending: false,
          error: {
            status: error instanceof NativeSessionError && error.terminal ? 401 : 502,
            message: 'Session unavailable',
          },
        });
    } finally {
      if (epoch === generation) profilePending = null;
    }
    return state;
  })();
  profilePending = request;
  return request;
}

export async function refreshNativeAccountSession(): Promise<NativeAccountState> {
  const epoch = generation;
  if (profilePending) await profilePending;
  if (epoch !== generation) return state;
  return getNativeAccountSession();
}
export type NativeAuthIntent = 'login' | 'register' | 'reset' | 'oidc' | 'mfa' | 'delete';
let authenticating = false;
export async function authenticateNative(intent: NativeAuthIntent): Promise<boolean> {
  if (authenticating) return false;
  const plugin = bridge();
  authenticating = true;
  invalidateNativeSession();
  const epoch = generation;
  try {
    await import('./sign-out').then((m) => m.forgetLocalData({ preserveOfflineFiles: true }));
    if (epoch !== generation) return false;
    const result = (await plugin.authenticate({ intent })) as {
      authenticated?: boolean;
      deleted?: boolean;
    } | null;
    if (epoch !== generation) return false;
    if (result?.deleted) {
      invalidateNativeSession();
      await import('./sign-out').then((m) => m.forgetLocalData());
      window.location.replace('/welcome');
      return false;
    }
    await getNativeAccountSession();
    if (state.data) await plugin.verifyIdentity?.().catch(() => {});
    return Boolean(result?.authenticated && state.data);
  } finally {
    authenticating = false;
  }
}

export async function clearNativeSession(): Promise<void> {
  invalidateNativeSession();
  await bridge().clear();
}
