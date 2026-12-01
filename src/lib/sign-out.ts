import { isLocalNative, clearNativeSession } from './native-session';
import { authClient } from '@/lib/auth-client';
import { resetBootstrapCache } from './bootstrap';
import { setOfflineUser } from './offline/identity';
import { clearOfflineData } from './offline/sync';
import { wipePersistedQueries } from './query-cache';
import { purgeDownloadedBooks } from './offline/books';
import { resetActiveTenant } from './language-cache';

async function purgeServiceWorkerRuntimeCaches(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    reg?.active?.postMessage({ type: 'PURGE_RUNTIME_CACHES' });
  } catch {
    // Best-effort cache cleanup
  }
}

export async function forgetLocalData(
  options: { preserveOfflineFiles?: boolean } = {},
): Promise<void> {
  const queriesPurged = wipePersistedQueries();
  resetActiveTenant();
  resetBootstrapCache();
  setOfflineUser(null);
  try {
    await Promise.allSettled([
      queriesPurged,
      options.preserveOfflineFiles ? Promise.resolve() : purgeDownloadedBooks(),
      options.preserveOfflineFiles ? Promise.resolve() : clearOfflineData(),
      purgeServiceWorkerRuntimeCaches(),
    ]);
  } catch {
    // A failed wipe must not keep the user signed in; the login page wipes again.
  }
}

export async function signOutAndForget() {
  if (isLocalNative()) {
    const clearing = clearNativeSession();
    await forgetLocalData();
    await clearing;
    return { data: { success: true }, error: null };
  }
  await forgetLocalData();
  return authClient.signOut();
}
