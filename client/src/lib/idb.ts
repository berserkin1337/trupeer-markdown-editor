/**
 * Minimal IndexedDB blob store used by the mock API to keep uploaded image bytes out of
 * localStorage (which only holds a few MB). Every helper degrades gracefully: if IndexedDB is
 * unavailable (e.g. some private-browsing modes) callers simply lose cross-reload blob persistence
 * instead of crashing.
 */

const DB_NAME = 'trupeer-mock';
const DB_VERSION = 1;
const STORE = 'image-blobs';

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function runTransaction<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  return openDb().then(
    (db) =>
      new Promise<T | null>((resolve) => {
        if (!db) {
          resolve(null);
          return;
        }
        try {
          const tx = db.transaction(STORE, mode);
          const request = work(tx.objectStore(STORE));
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => resolve(null);
          tx.onabort = () => resolve(null);
        } catch {
          resolve(null);
        }
      }),
  );
}

export async function putBlob(id: string, blob: Blob): Promise<void> {
  await runTransaction('readwrite', (store) => store.put(blob, id));
}

export async function getBlob(id: string): Promise<Blob | null> {
  const result = await runTransaction<Blob>('readonly', (store) => store.get(id) as IDBRequest<Blob>);
  return result instanceof Blob ? result : null;
}

export async function deleteBlob(id: string): Promise<void> {
  await runTransaction('readwrite', (store) => store.delete(id));
}
