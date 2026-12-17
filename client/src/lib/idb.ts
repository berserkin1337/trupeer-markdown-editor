import { ApiError } from '../types';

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
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise.then((db) => {
    if (!db) dbPromise = null;
    return db;
  });
}

async function runTransaction<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  if (!db) throw new ApiError(507, 'Browser image storage is unavailable.');
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = work(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error ?? request.error);
    });
  } catch {
    throw new ApiError(507, 'Browser image storage could not complete the operation.');
  }
}

export async function putBlob(id: string, blob: Blob): Promise<void> {
  await runTransaction('readwrite', (store) => store.put(blob, id));
}

export async function getBlob(id: string): Promise<Blob | null> {
  const result: unknown = await runTransaction('readonly', (store) => store.get(id));
  return result instanceof Blob ? result : null;
}

export async function deleteBlob(id: string): Promise<void> {
  await runTransaction('readwrite', (store) => store.delete(id));
}
