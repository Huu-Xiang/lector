import { secretHash } from './native-sessions';
const entries = new Map<string, { count: number; until: number }>();
export function allowNativeProof(key: string, limit = 30): boolean {
  const now = Date.now();
  if (entries.size >= 10000) {
    for (const [k, v] of entries) if (v.until <= now) entries.delete(k);
  }
  const id = secretHash(key);
  let entry = entries.get(id);
  if (!entry || entry.until <= now) {
    if (entries.size >= 10000 && !entry) return false;
    entry = { count: 0, until: now + 60_000 };
    entries.set(id, entry);
  }
  return ++entry.count <= limit;
}
