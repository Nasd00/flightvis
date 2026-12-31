/**
 * The trip library's storage: one IndexedDB object store, keyed by trip id.
 *
 * Hand-rolled rather than wrapped in `idb` or Dexie — the whole surface is four
 * operations on one store, and a dependency costs more than it saves at that
 * size. (If this ever grows indexes or migrations past a second version, take
 * the dependency; this is not a position worth defending.)
 *
 * Every operation resolves rather than rejects when the database is not
 * available: a private window, a disabled-storage policy, or Node under the
 * test runner. Losing the library is a degraded editor, not a broken one — the
 * open trip still round-trips through `localStorage`, which is the reason the
 * active document is mirrored there in the first place.
 */

import { parseTripRecord, type TripRecord } from './schema';

export const DB_NAME = 'flightvis';
export const DB_VERSION = 1;
export const TRIP_STORE = 'trips';

function indexedDb(): IDBFactory | null {
  try {
    return globalThis.indexedDB ?? null;
  } catch {
    return null;
  }
}

export function isLibrarySupported(): boolean {
  return indexedDb() !== null;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  const factory = indexedDb();
  if (!factory) return (dbPromise = Promise.resolve(null));

  dbPromise = new Promise((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(TRIP_STORE)) {
        db.createObjectStore(TRIP_STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    // Another tab holding an old version open: there is no second version yet,
    // so this cannot happen today, but a silent hang here would be the worst
    // possible boot failure.
    request.onblocked = () => resolve(null);
  });
  return dbPromise;
}

function run<T>(
  mode: IDBTransactionMode,
  body: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | null> {
  return openDb().then(
    (db) =>
      new Promise<T | null>((resolve) => {
        if (!db) {
          resolve(null);
          return;
        }
        try {
          const tx = db.transaction(TRIP_STORE, mode);
          const request = body(tx.objectStore(TRIP_STORE));
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => resolve(null);
          tx.onabort = () => resolve(null);
        } catch {
          resolve(null);
        }
      }),
  );
}

/**
 * The library's four operations, behind an interface.
 *
 * Not indirection for its own sake: IndexedDB cannot be reached from the test
 * runner, and "switching trips does not leak state between them" is exactly the
 * logic that has to be covered by a test rather than by clicking. An in-memory
 * implementation also happens to be what a browser that refuses IndexedDB
 * wants, so the seam earns its keep twice.
 */
export interface TripStorage {
  getAll(): Promise<TripRecord[]>;
  get(id: string): Promise<TripRecord | null>;
  put(record: TripRecord): Promise<void>;
  remove(id: string): Promise<void>;
}

export const indexedDbStorage: TripStorage = {
  async getAll() {
    const rows = await run<unknown[]>(
      'readonly',
      (store) => store.getAll() as IDBRequest<unknown[]>,
    );
    if (!rows) return [];
    return rows.map(parseTripRecord).filter((r): r is TripRecord => r !== null);
  },

  async get(id) {
    const row = await run<unknown>('readonly', (store) => store.get(id) as IDBRequest<unknown>);
    return row === null || row === undefined ? null : parseTripRecord(row);
  },

  async put(record) {
    // Structured-clone needs plain data; the record already is, but a `Stop`
    // carrying something exotic from a future importer would abort the whole
    // transaction, so it goes through JSON on the way in.
    await run('readwrite', (store) =>
      store.put(JSON.parse(JSON.stringify(record)) as TripRecord) as IDBRequest<IDBValidKey>,
    );
  },

  async remove(id) {
    await run('readwrite', (store) => store.delete(id) as IDBRequest<undefined>);
  },
};

/**
 * An in-memory library: the test double, and the degraded browser path.
 *
 * Reads and writes are copies, like IndexedDB's own structured clone, so a test
 * that mutates what it read cannot reach back into the store and make a leak
 * between trips look like no leak at all.
 */
export function memoryStorage(seed: TripRecord[] = []): TripStorage {
  const clone = (record: TripRecord): TripRecord =>
    JSON.parse(JSON.stringify(record)) as TripRecord;
  const rows = new Map(seed.map((r) => [r.id, clone(r)]));
  return {
    getAll: () => Promise.resolve([...rows.values()].map(clone)),
    get: (id) => {
      const row = rows.get(id);
      return Promise.resolve(row ? clone(row) : null);
    },
    put: (record) => {
      rows.set(record.id, clone(record));
      return Promise.resolve();
    },
    remove: (id) => {
      rows.delete(id);
      return Promise.resolve();
    },
  };
}

let storage: TripStorage = indexedDbStorage;

export function tripStorage(): TripStorage {
  return storage;
}

/** Test seam: swap the library's backing store. */
export function setTripStorage(impl: TripStorage): void {
  storage = impl;
}

/** Test seam: forget the cached connection. */
export function resetDbConnection(): void {
  dbPromise = null;
  storage = indexedDbStorage;
}
