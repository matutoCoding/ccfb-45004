/**
 * IndexedDB 持久化。
 * 存储项：钻孔、箱元数据、条带（压缩 Blob）、拼接图元数据、裂隙编录、设置。
 * 大图（整张照片）按需懒生成（演示数据由种子确定性重建），不占库容。
 */

const DB_NAME = 'corelog-studio';
const DB_VERSION = 1;

export const STORES = {
  holes: 'holes',
  boxes: 'boxes',
  strips: 'strips',
  mosaics: 'mosaics',
  images: 'images',
  meta: 'meta',
} as const;

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of Object.values(STORES)) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath: 'id' });
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export async function idbPut(store: string, value: unknown): Promise<void> {
  await tx(store, 'readwrite', (s) => s.put(value as any));
}
export async function idbPutMany(store: string, values: unknown[]): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, 'readwrite');
    const s = t.objectStore(store);
    for (const v of values) s.put(v as any);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}
export async function idbGet<T>(store: string, key: string): Promise<T | undefined> {
  return tx(store, 'readonly', (s) => s.get(key)) as Promise<T | undefined>;
}
export async function idbGetAll<T>(store: string): Promise<T[]> {
  return tx(store, 'readonly', (s) => s.getAll()) as Promise<T[]>;
}
export async function idbDelete(store: string, key: string): Promise<void> {
  await tx(store, 'readwrite', (s) => s.delete(key));
}
export async function idbClear(store: string): Promise<void> {
  await tx(store, 'readwrite', (s) => s.clear());
}
export async function idbCount(store: string): Promise<number> {
  return tx(store, 'readonly', (s) => s.count());
}

/** 估算占用 */
export async function idbEstimate(): Promise<{ usage: number; quota: number }> {
  if (navigator.storage?.estimate) {
    const e = await navigator.storage.estimate();
    return { usage: e.usage ?? 0, quota: e.quota ?? 0 };
  }
  return { usage: 0, quota: 0 };
}
