const DB_NAME = 'readfox-offline';
const STATE_KEY = 'offline-v1';
const OPEN_TIMEOUT_MS = 1_000;

export type OfflineRecordStore = 'snapshots' | 'books';
type StoreName = OfflineRecordStore | 'state';

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => finish(null), OPEN_TIMEOUT_MS);
    function finish(db: IDBDatabase | null) {
      if (settled) {
        db?.close();
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(db);
    }
    try {
      const req = indexedDB.open(DB_NAME, 2);
      req.onupgradeneeded = () => {
        for (const name of ['state', 'snapshots', 'books']) {
          if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => db.close();
        finish(db);
      };
      req.onerror = () => finish(null);
      req.onblocked = () => finish(null);
    } catch {
      finish(null);
    }
  });
}

async function transact<T>(
  store: StoreName,
  mode: IDBTransactionMode,
  fallback: T,
  operation: (store: IDBObjectStore, setResult: (value: T) => void) => void,
): Promise<T> {
  const db = await openDb();
  if (!db) return fallback;
  return new Promise((resolve) => {
    let result = fallback;
    let settled = false;
    const finish = (value: T) => {
      if (settled) return;
      settled = true;
      db.close();
      resolve(value);
    };
    try {
      const tx = db.transaction(store, mode);
      tx.oncomplete = () => finish(result);
      tx.onerror = () => finish(fallback);
      tx.onabort = () => finish(fallback);
      operation(tx.objectStore(store), (value) => (result = value));
    } catch {
      finish(fallback);
    }
  });
}

function readRecord<T>(store: StoreName, key: string): Promise<T | undefined> {
  return transact<T | undefined>(store, 'readonly', undefined, (records, setResult) => {
    const request = records.get(key);
    request.onsuccess = () => setResult(request.result as T | undefined);
  });
}

function writeRecord<T>(store: StoreName, key: string, value: T): Promise<boolean> {
  return transact(store, 'readwrite', false, (records, setResult) => {
    records.put(value, key);
    setResult(true);
  });
}

export function readOfflineRecord<T>(
  store: OfflineRecordStore,
  key: string,
): Promise<T | undefined> {
  return readRecord<T>(store, key);
}

export function writeOfflineRecord<T>(
  store: OfflineRecordStore,
  key: string,
  value: T,
): Promise<boolean> {
  return writeRecord(store, key, value);
}

export async function deleteOfflineRecord(store: OfflineRecordStore, key: string): Promise<void> {
  await transact(store, 'readwrite', false, (records, setResult) => {
    records.delete(key);
    setResult(true);
  });
}

export function listOfflineRecords<T>(
  store: OfflineRecordStore,
): Promise<Array<{ id: string; value: T }>> {
  return transact<Array<{ id: string; value: T }>>(store, 'readonly', [], (records, setResult) => {
    const values: Array<{ id: string; value: T }> = [];
    const request = records.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        setResult(values);
        return;
      }
      values.push({ id: String(cursor.key), value: cursor.value as T });
      cursor.continue();
    };
  });
}

export async function deleteOfflineRecords<T>(
  store: OfflineRecordStore,
  shouldDelete: (id: string, value: T) => boolean,
): Promise<void> {
  await transact(store, 'readwrite', false, (records, setResult) => {
    const request = records.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        setResult(true);
        return;
      }
      try {
        if (shouldDelete(String(cursor.key), cursor.value as T)) cursor.delete();
        cursor.continue();
      } catch {
        records.transaction.abort();
      }
    };
  });
}

export async function readWebOfflineFile(): Promise<string | null> {
  const content = await readRecord<unknown>('state', STATE_KEY);
  return typeof content === 'string' ? content : null;
}

export async function writeWebOfflineFile(content: string): Promise<void> {
  await writeRecord('state', STATE_KEY, content);
}
