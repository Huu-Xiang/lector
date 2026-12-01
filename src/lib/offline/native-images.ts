import { isLocalNative } from '../native-session';
async function path(cache: string, url?: string) {
  const hash = async (value: string) =>
    Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))),
      (b) => b.toString(16).padStart(2, '0'),
    ).join('');
  const directory = 'book-images/' + (await hash(cache));
  return url ? directory + '/' + (await hash(url)) : directory;
}
function filesystem() {
  const fs =
    typeof window !== 'undefined' && isLocalNative() ? window.Capacitor?.Plugins?.Filesystem : null;
  if (!fs) throw new Error('Native image storage unavailable');
  return fs;
}
export async function writeNativeImage(cache: string, url: string, blob: Blob): Promise<void> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  await filesystem().writeFile({
    path: await path(cache, url),
    data: JSON.stringify({ type: blob.type, data: btoa(binary) }),
    encoding: 'utf8',
    directory: 'DATA',
    recursive: true,
  });
}
export async function readNativeImage(cache: string, url: string): Promise<Blob | null> {
  try {
    const result = (await filesystem().readFile({
      path: await path(cache, url),
      directory: 'DATA',
      encoding: 'utf8',
    })) as { data?: string };
    if (!result.data || result.data.length > 7_000_000) return null;
    const saved = JSON.parse(result.data) as { type: string; data: string };
    const bytes = Uint8Array.from(atob(saved.data), (v) => v.charCodeAt(0));
    return new Blob([bytes], { type: saved.type });
  } catch {
    return null;
  }
}
export async function removeNativeImages(cache: string): Promise<void> {
  if (!isLocalNative()) return;
  try {
    await filesystem().rmdir({ path: await path(cache), directory: 'DATA', recursive: true });
  } catch {
    /* Missing directory needs no cleanup. */
  }
}
