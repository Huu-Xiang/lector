import { parseOfflineState, type OfflineLesson } from './offline/store';

export interface IdentityReceipt {
  userId: string;
  issuer: string;
}
export function startupLessons(
  receipt: IdentityReceipt | null,
  issuer: string,
  raw: string | null,
): OfflineLesson[] {
  if (!receipt || receipt.issuer !== issuer || !receipt.userId || receipt.userId === 'local')
    return [];
  return parseOfflineState(raw).lessons.filter(
    (lesson) => lesson && lesson.userId === receipt.userId && typeof lesson.id === 'string',
  );
}
export async function readStartupLessons(): Promise<OfflineLesson[]> {
  const plugin = window.Capacitor?.Plugins?.NativeCredentials;
  if (!plugin?.identity) return [];
  try {
    const receipt = (await plugin.identity()) as IdentityReceipt | null;
    if (!receipt) return [];
    const file = (await window.Capacitor?.Plugins?.Filesystem?.readFile?.({
      path: 'offline.json',
      directory: 'DATA',
      encoding: 'utf8',
    })) as { data?: string } | null;
    const current = (await plugin.identity()) as IdentityReceipt | null;
    if (current?.userId !== receipt.userId || current?.issuer !== receipt.issuer) return [];
    return startupLessons(current, window.__ENV__?.API_URL ?? '', file?.data ?? null);
  } catch {
    return [];
  }
}
