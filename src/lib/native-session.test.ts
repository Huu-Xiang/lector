import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  invalidateNativeSession,
  nativeAccess,
  nativeFetch,
  nativeAccountSnapshot,
  getNativeAccountSession,
  refreshNativeAccountSession,
} from './native-session';
const token = 'rfna_' + 'a'.repeat(64);
const access = vi.fn();
const clear = vi.fn();
beforeEach(() => {
  vi.stubGlobal('window', {
    location: { protocol: 'capacitor:', hostname: 'localhost', port: '' },
    __ENV__: { IOS_LOCAL_BUNDLE: '1', API_URL: 'https://readfox.app' },
    Capacitor: { Plugins: { NativeCredentials: { access, clear, authenticate: vi.fn() } } },
  });
  clear.mockReset().mockResolvedValue(undefined);
  access.mockReset().mockResolvedValue({
    issuer: 'https://readfox.app',
    accessToken: token,
    accessExpiresAt: Date.now() + 300000,
  });
  invalidateNativeSession();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
describe('local API transport', () => {
  it('fetches a fresh profile after an older in-flight profile settles', async () => {
    const profile = {
      user: {
        id: 'a',
        name: 'Old name',
        email: 'a@example.test',
        emailVerified: true,
        createdAt: '2026-01-01',
      },
      session: { id: 'family', userId: 'a' },
    };
    let deliver!: (response: Response) => void;
    const fetch = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            deliver = resolve;
          }),
      )
      .mockResolvedValueOnce(
        Response.json({ ...profile, user: { ...profile.user, name: 'New name' } }),
      );
    vi.stubGlobal('fetch', fetch);
    const oldRequest = getNativeAccountSession();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const freshRequest = refreshNativeAccountSession();
    deliver(Response.json(profile));
    await Promise.all([oldRequest, freshRequest]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(nativeAccountSnapshot().data?.user.name).toBe('New name');
  });

  it('does not refresh an old account after logout during profile refresh', async () => {
    let deliver!: (response: Response) => void;
    const fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          deliver = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetch);
    const oldRequest = getNativeAccountSession();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const refresh = refreshNativeAccountSession();
    invalidateNativeSession();
    deliver(Response.json({ user: { id: 'a' }, session: { id: 'family' } }));
    await Promise.all([oldRequest, refresh]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(nativeAccountSnapshot().data).toBeNull();
  });
  it('deduplicates access readiness and omits cookies, redirects and caller authorization', async () => {
    await Promise.all([nativeAccess(), nativeAccess()]);
    expect(access).toHaveBeenCalledTimes(1);
    const fetch = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetch);
    await nativeFetch('/api/bootstrap');
    expect(fetch.mock.calls[0][0]).toBe('https://readfox.app/api/bootstrap');
    expect(fetch.mock.calls[0][1].credentials).toBe('omit');
    expect(fetch.mock.calls[0][1].redirect).toBe('error');
    expect(fetch.mock.calls[0][1].headers.get('Authorization')).toBe('Bearer ' + token);
    await expect(nativeFetch('https://evil.test/api/bootstrap')).rejects.toThrow();
    await expect(
      nativeFetch('/api/bootstrap', { headers: { Authorization: 'Bearer other' } }),
    ).rejects.toThrow();
  });
  it('retries only explicit pre-handler access expiry, never arbitrary POST errors', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('{}', { status: 401, headers: { 'X-Readfox-Access-Expired': '1' } }),
      )
      .mockResolvedValueOnce(new Response('{}'));
    vi.stubGlobal('fetch', fetch);
    await nativeFetch('/api/review/answer', { method: 'POST', body: '{}' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(access).toHaveBeenCalledTimes(2);
    fetch.mockReset().mockResolvedValue(new Response('{}', { status: 500 }));
    await nativeFetch('/api/review/answer', { method: 'POST', body: '{}' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('ignores late responses after logout and preserves profile on network failure', async () => {
    const profile = {
      user: {
        id: 'a',
        name: 'A',
        email: 'a@example.test',
        emailVerified: true,
        createdAt: '2026-01-01',
      },
      session: { id: 'family', userId: 'a' },
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(profile)));
    await getNativeAccountSession();
    expect(nativeAccountSnapshot().data?.user.id).toBe('a');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    await getNativeAccountSession();
    expect(nativeAccountSnapshot().data?.user.id).toBe('a');
    let deliver!: (response: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise((resolve) => {
            deliver = resolve;
          }),
      ),
    );
    const request = getNativeAccountSession();
    await Promise.resolve();
    await Promise.resolve();
    invalidateNativeSession();
    deliver(Response.json(profile));
    await request;
    expect(nativeAccountSnapshot().data).toBeNull();
  });
  it('discards late credentials and honors abort before sending', async () => {
    let deliver!: (value: unknown) => void;
    access.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deliver = resolve;
        }),
    );
    const request = nativeAccess();
    invalidateNativeSession();
    deliver({
      issuer: 'https://readfox.app',
      accessToken: token,
      accessExpiresAt: Date.now() + 300000,
    });
    await expect(request).rejects.toThrow();
    const controller = new AbortController();
    controller.abort();
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(nativeFetch('/api/bootstrap', { signal: controller.signal })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
});

it('only tagged credential rejection clears identity; handler 401 responses preserve the session', async () => {
  const profile = {
    user: {
      id: 'a',
      name: 'A',
      email: 'a@example.test',
      emailVerified: true,
      createdAt: '2026-01-01',
    },
    session: { id: 'family', userId: 'a' },
  };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(profile)));
  await getNativeAccountSession();
  const fetcher = vi.fn().mockResolvedValue(new Response('{}', { status: 401 }));
  vi.stubGlobal('fetch', fetcher);
  await nativeFetch('/api/llm-status/test', { method: 'POST', body: '{}' });
  expect(nativeAccountSnapshot().data?.user.id).toBe('a');
  fetcher.mockResolvedValue(
    new Response('{}', { status: 401, headers: { 'X-Readfox-Session-Rejected': '1' } }),
  );
  await nativeFetch('/api/bootstrap');
  expect(nativeAccountSnapshot().data).toBeNull();
});

it('does not send an A write as B after an asynchronous consent guard', async () => {
  const { apiFetch, registerAiRequestGuard } = await import('./api-base');
  let release!: (allowed: boolean) => void;
  registerAiRequestGuard(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  try {
    const request = apiFetch('/api/vocab', { method: 'POST', body: '{"text":"account A word"}' });
    invalidateNativeSession();
    release(true);
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetcher).not.toHaveBeenCalled();
  } finally {
    registerAiRequestGuard(null);
  }
});
