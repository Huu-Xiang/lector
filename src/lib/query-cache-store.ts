import {
  deleteOfflineRecord,
  deleteOfflineRecords,
  listOfflineRecords,
  readOfflineRecord,
  writeOfflineRecord,
} from './offline/idb';
import type { QueryKey, QueryMatch } from './query-cache';

const PREFIX = 'lector-qc:';
export const MAX_RECORD_AGE_MS = 14 * 24 * 60 * 60 * 1000;
/** Serialized characters; localStorage holds about 5 MB per origin. */
export const MAX_RECORD_CHARS = 1_000_000;

interface StoredRecord {
  k: QueryKey;
  s: number;
  v: unknown;
}

export interface QueryRecord {
  key: QueryKey;
  savedAt: number;
  value: unknown;
}

const parsed = new Map<string, { raw: string; record: StoredRecord }>();
const snapshots = new Map<string, StoredRecord>();
let revision = 0;
let persistenceQueue: Promise<void> = Promise.resolve();

function enqueue(operation: () => Promise<unknown>): Promise<void> {
  persistenceQueue = persistenceQueue.then(operation, operation).then(
    () => undefined,
    () => undefined,
  );
  return persistenceQueue;
}

function validRecord(id: string, record: StoredRecord | undefined | null): record is StoredRecord {
  if (!record || !record.k || !Number.isFinite(record.s)) return false;
  const { tenant, language, scope, params } = record.k;
  return (
    typeof tenant === 'string' &&
    tenant.length > 0 &&
    typeof scope === 'string' &&
    (language === undefined || typeof language === 'string') &&
    id === JSON.stringify([tenant, language ?? null, scope, params ?? []]) &&
    Date.now() - record.s <= MAX_RECORD_AGE_MS
  );
}

export async function readPersistedRecord(id: string): Promise<QueryRecord | null> {
  const captured = revision;
  await persistenceQueue;
  if (captured !== revision) return null;
  const record = await readOfflineRecord<StoredRecord>('snapshots', id);
  if (captured !== revision) return null;
  if (!validRecord(id, record)) {
    if (record) {
      void enqueue(() =>
        deleteOfflineRecords<StoredRecord>(
          'snapshots',
          (recordId, value) => recordId === id && !validRecord(recordId, value),
        ),
      );
    }
    return null;
  }
  const current = snapshots.get(id);
  const newest = current && current.s >= record.s ? current : record;
  snapshots.set(id, newest);
  return { key: newest.k, savedAt: newest.s, value: newest.v };
}

export async function hydrateRecords(tenant: string): Promise<void> {
  const captured = revision;
  await persistenceQueue;
  const records = await listOfflineRecords<StoredRecord>('snapshots');
  if (captured !== revision) return;
  for (const { id, value } of records) {
    if (validRecord(id, value) && value.k.tenant === tenant) {
      const current = snapshots.get(id);
      if (!current || current.s < value.s) snapshots.set(id, value);
    }
  }
}

export function matches(key: QueryKey, match: QueryMatch): boolean {
  if (match.scope !== undefined && key.scope !== match.scope) return false;
  if (match.tenant !== undefined && key.tenant !== match.tenant) return false;
  if (match.language !== undefined && key.language !== match.language) return false;
  return true;
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : (window.localStorage ?? null);
  } catch {
    return null;
  }
}

function parse(storageKey: string, raw: string | null): StoredRecord | null {
  if (raw === null) return null;
  const memo = parsed.get(storageKey);
  if (memo?.raw === raw) return memo.record;
  try {
    const record = JSON.parse(raw) as StoredRecord;
    parsed.set(storageKey, { raw, record });
    return record;
  } catch {
    return null;
  }
}

/** The storage key holds the serialized query key, so matching never parses a value. */
function keyOf(storageKey: string): QueryKey | null {
  try {
    const [tenant, language, scope, params] = JSON.parse(storageKey.slice(PREFIX.length)) as [
      string,
      string | null,
      string,
      QueryKey['params'],
    ];
    return { tenant, language: language ?? undefined, scope, params };
  } catch {
    return null;
  }
}

function removeBestEffort(store: Storage, storageKey: string): void {
  parsed.delete(storageKey);
  try {
    store.removeItem(storageKey);
  } catch {
    // A failing storage only means the record outlives this call.
  }
}

export function readRecord(id: string): QueryRecord | null {
  const store = storage();
  const storageKey = PREFIX + id;
  let record = snapshots.get(id) ?? null;
  if (store) {
    try {
      const local = parse(storageKey, store.getItem(storageKey));
      if (local && (!record || local.s >= record.s)) record = local;
    } catch {
      // IndexedDB snapshots remain available when localStorage is blocked.
    }
  }
  if (!validRecord(id, record)) {
    snapshots.delete(id);
    if (store) removeBestEffort(store, storageKey);
    return null;
  }
  return { key: record.k, savedAt: record.s, value: record.v };
}

export function hasRecord(id: string): boolean {
  return readRecord(id) !== null;
}

export function writeRecord(id: string, key: QueryKey, value: unknown): void {
  if (typeof window === 'undefined') return;
  const store = storage();
  const storageKey = PREFIX + id;
  let raw: string;
  const record = { k: key, s: Date.now(), v: value } satisfies StoredRecord;
  try {
    raw = JSON.stringify(record);
  } catch {
    snapshots.delete(id);
    if (store) removeBestEffort(store, storageKey);
    void enqueue(() => deleteOfflineRecord('snapshots', id));
    return;
  }
  if (typeof indexedDB !== 'undefined') {
    snapshots.set(id, record);
    const captured = revision;
    void enqueue(() =>
      captured === revision ? writeOfflineRecord('snapshots', id, record) : Promise.resolve(false),
    );
  }
  if (!store) return;
  if (raw.length > MAX_RECORD_CHARS) {
    removeBestEffort(store, storageKey);
    return;
  }
  try {
    store.setItem(storageKey, raw);
  } catch {
    removeBestEffort(store, storageKey);
  }
}

function forEachRecord(visit: (storageKey: string, key: QueryKey | null) => boolean): void {
  const store = storage();
  if (!store) return;
  const doomed: string[] = [];
  try {
    for (let i = 0; i < store.length; i += 1) {
      const storageKey = store.key(i);
      if (storageKey?.startsWith('readfox-library-catalog-v1-')) {
        doomed.push(storageKey);
        continue;
      }
      if (!storageKey?.startsWith(PREFIX)) continue;
      if (visit(storageKey, keyOf(storageKey))) doomed.push(storageKey);
    }
  } catch {
    return;
  }
  for (const storageKey of doomed) removeBestEffort(store, storageKey);
}

export function removeRecords(match: QueryMatch): Promise<void> {
  revision += 1;
  forEachRecord((_, key) => !key || matches(key, match));
  for (const [id, record] of snapshots) {
    if (matches(record.k, match)) snapshots.delete(id);
  }
  return enqueue(() =>
    deleteOfflineRecords<StoredRecord>(
      'snapshots',
      (id, record) => !validRecord(id, record) || matches(record.k, match),
    ),
  );
}

export function keepNewestRecords(match: QueryMatch, head: string, keep: number): void {
  const store = storage();
  const found = new Map<string, number>();
  forEachRecord((storageKey, key) => {
    if (!store || !key || key.params?.[0] !== head || !matches(key, match)) return false;
    const record = parse(storageKey, store.getItem(storageKey));
    found.set(storageKey.slice(PREFIX.length), record?.s ?? 0);
    return false;
  });
  for (const [id, record] of snapshots) {
    if (record.k.params?.[0] === head && matches(record.k, match)) found.set(id, record.s);
  }
  const ordered = [...found].sort((a, b) => b[1] - a[1]);
  for (const [id] of ordered.slice(Math.max(0, keep))) {
    snapshots.delete(id);
    if (store) removeBestEffort(store, PREFIX + id);
  }
  void enqueue(async () => {
    const records = await listOfflineRecords<StoredRecord>('snapshots');
    const matching = records
      .filter(
        ({ id, value }) =>
          validRecord(id, value) && value.k.params?.[0] === head && matches(value.k, match),
      )
      .sort((a, b) => b.value.s - a.value.s);
    for (const { id } of matching.slice(Math.max(0, keep))) {
      await deleteOfflineRecord('snapshots', id);
    }
  });
}

export function dropOtherTenantRecords(tenant: string): Promise<void> {
  revision += 1;
  forEachRecord((_, key) => !key || key.tenant !== tenant);
  for (const [id, record] of snapshots) {
    if (record.k.tenant !== tenant) snapshots.delete(id);
  }
  return enqueue(() =>
    deleteOfflineRecords<StoredRecord>(
      'snapshots',
      (id, record) => !validRecord(id, record) || record.k.tenant !== tenant,
    ),
  );
}

export function wipeRecords(): Promise<void> {
  revision += 1;
  snapshots.clear();
  parsed.clear();
  forEachRecord(() => true);
  return enqueue(() => deleteOfflineRecords('snapshots', () => true));
}
