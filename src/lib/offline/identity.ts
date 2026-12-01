export const OFFLINE_IDENTITY_EVENT = 'readfox-offline-identity';
const OFFLINE_USER_STORAGE_KEY = 'readfox-offline-user';

let current: string | null = null;
let version = 0;
const listeners = new Set<() => void>();

export function subscribeOfflineIdentity(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getOfflineIdentityVersion(): number {
  return version;
}
const waiting = new Set<(userId: string) => void>();

/** The signed-in account id (or 'local' in selfhost); tags every offline entry. */
export function setOfflineUser(userId: string | null): void {
  const changed = current !== userId;
  if (changed) version++;
  current = userId;
  if (changed) listeners.forEach((listener) => listener());
  if (changed && typeof window !== 'undefined' && window.dispatchEvent) {
    queueMicrotask(() => window.dispatchEvent(new Event(OFFLINE_IDENTITY_EVENT)));
  }
  if (typeof window !== 'undefined') {
    try {
      if (userId) {
        window.localStorage.setItem(OFFLINE_USER_STORAGE_KEY, userId);
      } else {
        window.localStorage.removeItem(OFFLINE_USER_STORAGE_KEY);
      }
    } catch {
      // Storage blocked (private browsing)
    }
  }
  if (userId) {
    waiting.forEach((resolve) => resolve(userId));
    waiting.clear();
  }
}

export function getOfflineUser(): string | null {
  return current;
}

/** The reader can load before the session does; wait briefly for it. */
export function waitForOfflineUser(timeoutMs: number): Promise<string | null> {
  if (current) return Promise.resolve(current);
  return new Promise((resolve) => {
    const done = (userId: string | null) => {
      waiting.delete(onUser);
      resolve(userId);
    };
    const onUser = (userId: string) => done(userId);
    waiting.add(onUser);
    setTimeout(() => done(current), timeoutMs);
  });
}
