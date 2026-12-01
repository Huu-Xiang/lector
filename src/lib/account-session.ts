'use client';
import { useEffect, useSyncExternalStore } from 'react';
import { authClient } from './auth-client';
import {
  getNativeAccountSession,
  isLocalNative,
  nativeAccountSnapshot,
  subscribeNativeAccount,
} from './native-session';
const server = { data: null, isPending: true, error: null };
function useNativeAccountSession() {
  const value = useSyncExternalStore(subscribeNativeAccount, nativeAccountSnapshot, () => server);
  useEffect(() => {
    void getNativeAccountSession();
  }, []);
  return { ...value, refetch: getNativeAccountSession };
}
export function useAccountSession() {
  const useSession = isLocalNative() ? useNativeAccountSession : authClient.useSession;
  return useSession();
}
export const getAccountSession = () =>
  isLocalNative() ? getNativeAccountSession() : authClient.getSession();
