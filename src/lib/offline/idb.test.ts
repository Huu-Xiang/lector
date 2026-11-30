import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  deleteOfflineRecord,
  deleteOfflineRecords,
  listOfflineRecords,
  readOfflineRecord,
  readWebOfflineFile,
  writeOfflineRecord,
  writeWebOfflineFile,
} from './idb';
import {
  cachedQuery,
  clearQueryCache,
  dropOtherUsersRecords,
  hydratePersistedQueries,
  invalidateQueries,
  peekQuery,
  wipePersistedQueries,
  type QueryKey,
} from '../query-cache';

function installIndexedDb() {
  const stores = new Map<string, Map<string, unknown>>();
  let pauseReads = false;
  const waitingReads: Array<() => void> = [];
  const database = {
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore: (name: string) => stores.set(name, new Map()),
    close: vi.fn(),
    transaction: (name: string) => {
      const values = stores.get(name)!;
      let pending = 0;
      let aborted = false;
      const tx = {
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onabort: null as (() => void) | null,
        abort() {
          aborted = true;
          tx.onabort?.();
        },
        objectStore: () => records,
      };
      function task(run: () => void) {
        pending += 1;
        queueMicrotask(() => {
          if (!aborted) run();
          pending -= 1;
          queueMicrotask(() => {
            if (pending === 0 && !aborted) tx.oncomplete?.();
          });
        });
      }
      const records = {
        transaction: tx,
        get(key: string) {
          const req = { result: undefined as unknown, onsuccess: null as (() => void) | null };
          const run = () =>
            task(() => {
              req.result = structuredClone(values.get(key));
              req.onsuccess?.();
            });
          if (pauseReads) waitingReads.push(run);
          else run();
          return req;
        },
        put(value: unknown, key: string) {
          task(() => values.set(key, structuredClone(value)));
        },
        delete(key: string) {
          task(() => values.delete(key));
        },
        openCursor() {
          const req = { result: null as unknown, onsuccess: null as (() => void) | null };
          const keys = [...values.keys()];
          let index = 0;
          function advance() {
            task(() => {
              const key = keys[index++];
              req.result =
                key === undefined
                  ? null
                  : {
                      key,
                      value: structuredClone(values.get(key)),
                      continue: advance,
                      delete: () => records.delete(key),
                    };
              req.onsuccess?.();
            });
          }
          advance();
          return req;
        },
      };
      return tx;
    },
  };
  const open = vi.fn(() => {
    const req = {
      result: database,
      onupgradeneeded: null as (() => void) | null,
      onsuccess: null as (() => void) | null,
    };
    queueMicrotask(() => {
      req.onupgradeneeded?.();
      req.onsuccess?.();
    });
    return req;
  });
  vi.stubGlobal('indexedDB', { open });
  vi.stubGlobal('window', { localStorage: undefined, dispatchEvent: vi.fn() });
  return {
    stores,
    open,
    pauseReads: () => {
      pauseReads = true;
    },
    releaseReads: () => {
      pauseReads = false;
      waitingReads.splice(0).forEach((run) => run());
    },
    waitingReads,
  };
}

const key = (tenant = 'a', language = 'en'): QueryKey => ({
  tenant,
  language,
  scope: 'collections',
});
const id = (k: QueryKey) => JSON.stringify([k.tenant, k.language ?? null, k.scope, k.params ?? []]);
const snapshot = (k: QueryKey, value: unknown) => ({ k, s: Date.now(), v: value });
let database: ReturnType<typeof installIndexedDb>;

beforeEach(async () => {
  database = installIndexedDb();
  await wipePersistedQueries();
});

afterEach(async () => {
  database.releaseReads();
  await wipePersistedQueries();
  vi.unstubAllGlobals();
});

async function waitForRead() {
  for (let i = 0; i < 30 && database.waitingReads.length === 0; i += 1) await Promise.resolve();
  expect(database.waitingReads.length).toBeGreaterThan(0);
}

describe('IndexedDB v2 persistence', () => {
  it('preserves offline-v1 JSON and separates snapshots from explicit downloads', async () => {
    const content = JSON.stringify({
      version: 1,
      lessons: [
        {
          userId: 'a',
          id: 'chapter',
          title: 'Book',
          language: 'en',
          text: 'Saved text',
          openedAt: '2026-11-30T00:00:00Z',
        },
      ],
      queue: [],
    });
    await writeWebOfflineFile(content);
    await writeOfflineRecord('snapshots', 'a', { title: 'snapshot' });
    await writeOfflineRecord('books', 'a', { title: 'download' });
    await deleteOfflineRecords('snapshots', () => true);

    expect(await readWebOfflineFile()).toBe(content);
    expect(await readOfflineRecord('books', 'a')).toEqual({ title: 'download' });
    expect(await listOfflineRecords('snapshots')).toEqual([]);
    await deleteOfflineRecord('books', 'a');
    expect(await readOfflineRecord('books', 'a')).toBeUndefined();
    expect(database.open).toHaveBeenCalledWith('readfox-offline', 2);
  });

  it('returns no data when an upgrade is blocked', async () => {
    vi.stubGlobal('indexedDB', {
      open: () => {
        const req = { onblocked: null as (() => void) | null };
        queueMicrotask(() => req.onblocked?.());
        return req;
      },
    });
    expect(await readOfflineRecord('snapshots', 'a')).toBeUndefined();
    expect(await writeOfflineRecord('books', 'a', {})).toBe(false);
  });
});

describe('IndexedDB stale-while-revalidate', () => {
  it('serves a cold snapshot before the network finishes and deduplicates refreshes', async () => {
    await writeOfflineRecord('snapshots', id(key()), snapshot(key(), ['old']));
    let resolve!: (value: string[]) => void;
    const loader = vi.fn(
      () =>
        new Promise<string[]>((done) => {
          resolve = done;
        }),
    );
    const first = cachedQuery(key(), loader, { persist: true });
    const second = cachedQuery(key(), loader, { persist: true });

    await expect(first).resolves.toEqual(['old']);
    await expect(second).resolves.toEqual(['old']);
    expect(loader).toHaveBeenCalledTimes(1);
    resolve(['new']);
    await Promise.resolve();
    await hydratePersistedQueries('a');
    expect(peekQuery(key())).toEqual(['new']);
    expect((await readOfflineRecord<{ v: unknown }>('snapshots', id(key())))?.v).toEqual(['new']);
  });

  it('hydrates only the selected user and retains separate language snapshots', async () => {
    await writeOfflineRecord('snapshots', id(key()), snapshot(key(), 'english'));
    await writeOfflineRecord('snapshots', id(key('a', 'fr')), snapshot(key('a', 'fr'), 'french'));
    await writeOfflineRecord('snapshots', id(key('b')), snapshot(key('b'), 'other user'));
    await hydratePersistedQueries('a');

    expect(peekQuery(key())).toBe('english');
    expect(peekQuery(key('a', 'fr'))).toBe('french');
    expect(peekQuery(key('b'))).toBeUndefined();
    await dropOtherUsersRecords('a');
    expect(await readOfflineRecord('snapshots', id(key('b')))).toBeUndefined();
    expect(await readOfflineRecord('snapshots', id(key()))).toBeDefined();
  });

  it('purges memory and disk on sign-out and fences a delayed snapshot read', async () => {
    await writeOfflineRecord('snapshots', id(key()), snapshot(key(), 'secret'));
    database.pauseReads();
    const loader = vi.fn(async () => 'late');
    const query = cachedQuery(key(), loader, { persist: true });
    const rejected = expect(query).rejects.toMatchObject({ name: 'AbortError' });
    await waitForRead();
    await wipePersistedQueries();
    database.releaseReads();
    await rejected;

    expect(loader).not.toHaveBeenCalled();
    expect(peekQuery(key())).toBeUndefined();
    expect(await listOfflineRecords('snapshots')).toEqual([]);
  });

  it('does not persist a network result that finishes after a user switch', async () => {
    let resolve!: (value: string) => void;
    const pending = cachedQuery(
      key(),
      () =>
        new Promise<string>((done) => {
          resolve = done;
        }),
      {
        persist: true,
      },
    );
    for (let i = 0; i < 30 && !resolve; i += 1) await Promise.resolve();
    expect(resolve).toBeDefined();
    await dropOtherUsersRecords('b');
    resolve('old user');
    await pending;
    expect(peekQuery(key())).toBeUndefined();
    expect(await listOfflineRecords('snapshots')).toEqual([]);
  });

  it('invalidation fences hydration and waits for pending writes before deleting', async () => {
    await cachedQuery(key(), async () => 'old', { persist: true });
    await invalidateQueries({ tenant: 'a' });
    clearQueryCache();
    await hydratePersistedQueries('a');
    expect(peekQuery(key())).toBeUndefined();
    expect(await listOfflineRecords('snapshots')).toEqual([]);

    await writeOfflineRecord('snapshots', id(key()), snapshot(key(), 'stale'));
    database.pauseReads();
    const loader = vi.fn(async () => 'uncached late result');
    const pending = cachedQuery(key(), loader, { persist: true });
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await waitForRead();
    await invalidateQueries({ tenant: 'a' });
    clearQueryCache();
    database.releaseReads();
    await rejected;
    expect(loader).not.toHaveBeenCalled();
    expect(peekQuery(key())).toBeUndefined();
    expect(await listOfflineRecords('snapshots')).toEqual([]);
  });
});
