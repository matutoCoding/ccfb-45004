/** IndexedDB 封装。集中所有持久化访问, UI 只调用这里。 */

import type { Borehole, BoxRecord, CellRecord, FractureRecord, LithoSegment, StitchJob, SurveyRecord, TileRecord, RqdInterval } from './types';



const DB_NAME = 'corelog';
const DB_VERSION = 1;

export type StoreName =
  | 'boreholes'
  | 'boxes'
  | 'cells'
  | 'fractures'
  | 'litho'
  | 'survey'
  | 'photos'
  | 'tiles'
  | 'jobs'
  | 'meta'
  | 'rqd'
  | 'blobs';

const STORES: { name: StoreName; keyPath: string; indexes: { name: string; keyPath: string; unique?: boolean }[] }[] = [
  { name: 'boreholes', keyPath: 'id', indexes: [] },
  { name: 'boxes', keyPath: 'id', indexes: [{ name: 'byBorehole', keyPath: 'boreholeId' }] },
  { name: 'cells', keyPath: 'id', indexes: [{ name: 'byBorehole', keyPath: 'boreholeId' }, { name: 'byBox', keyPath: 'boxId' }] },
  { name: 'fractures', keyPath: 'id', indexes: [{ name: 'byBorehole', keyPath: 'boreholeId' }] },
  { name: 'litho', keyPath: 'id', indexes: [{ name: 'byBorehole', keyPath: 'boreholeId' }] },
  { name: 'survey', keyPath: 'id', indexes: [{ name: 'byBorehole', keyPath: 'boreholeId' }] },
  { name: 'photos', keyPath: 'key', indexes: [{ name: 'byBorehole', keyPath: 'boreholeId' }] },
  { name: 'tiles', keyPath: 'id', indexes: [{ name: 'byBorehole', keyPath: 'boreholeId' }] },
  { name: 'jobs', keyPath: 'boreholeId', indexes: [] },
  { name: 'meta', keyPath: 'key', indexes: [] },
  { name: 'rqd', keyPath: 'id', indexes: [{ name: 'byBorehole', keyPath: 'boreholeId' }] },
  { name: 'blobs', keyPath: 'key', indexes: [] },
];

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of STORES) {
        if (!db.objectStoreNames.contains(s.name)) {
          const os = db.createObjectStore(s.name, { keyPath: s.keyPath });
          for (const idx of s.indexes) os.createIndex(idx.name, idx.keyPath, { unique: !!idx.unique });
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return openDb().then(
    (db) =>
      new Promise<T | undefined>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const s = t.objectStore(store);
        let result: IDBRequest<T> | void;
        try {
          result = fn(s);
        } catch (e) {
          reject(e);
          return;
        }
        t.oncomplete = () => resolve(result ? (result as IDBRequest<T>).result : undefined);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      }),
  );
}

export async function putValue<T>(store: StoreName, value: T): Promise<void> {
  await tx(store, 'readwrite', (s) => s.put(value as unknown as any));
}
export async function putValues<T>(store: StoreName, values: T[]): Promise<void> {
  if (!values.length) return;
  await tx(store, 'readwrite', (s) => {
    for (const v of values) s.put(v as unknown as any);
  });
}
export async function get<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined> {
  return (await tx<T>(store, 'readonly', (s) => s.get(key))) as T | undefined;
}
export async function del(store: StoreName, key: IDBValidKey): Promise<void> {
  await tx(store, 'readwrite', (s) => s.delete(key));
}
export async function getAll<T>(store: StoreName): Promise<T[]> {
  const r = await tx<T[]>(store, 'readonly', (s) => s.getAll());
  return r ?? [];
}
export async function getAllBy<T>(store: StoreName, index: string, value: IDBValidKey): Promise<T[]> {
  const r = await tx<T[]>(store, 'readonly', (s) => s.index(index).getAll(value));
  return r ?? [];
}
export async function countBy(store: StoreName, index: string, value: IDBValidKey): Promise<number> {
  const r = await tx<number>(store, 'readonly', (s) => s.index(index).count(value));
  return r ?? 0;
}

// ---- 领域级 API ----

export const db = {
  async listBoreholes(): Promise<Borehole[]> {
    return (await getAll<Borehole>('boreholes')).sort((a, b) => a.name.localeCompare(b.name));
  },
  async saveBorehole(b: Borehole) {
    await putValue('boreholes', b);
  },
  async put<T>(storeName: StoreName, value: T) {
    await putValue(storeName, value);
  },
  async putMany<T>(storeName: StoreName, values: T[]) {
    await putValues(storeName, values);
  },
  async deleteBorehole(id: string) {
    for (const [store, index] of [
      ['boxes', 'byBorehole'],
      ['cells', 'byBorehole'],
      ['fractures', 'byBorehole'],
      ['litho', 'byBorehole'],
      ['survey', 'byBorehole'],
      ['photos', 'byBorehole'],
      ['tiles', 'byBorehole'],
      ['rqd', 'byBorehole'],
    ] as [StoreName, string][]) {
      const rows = await getAllBy<{ id: string }>(store, index, id);
      for (const r of rows) await del(store, (r as any).id ?? (r as any).key);
    }
    await del('jobs', id);
    await del('boreholes', id);
  },
  async boxes(id: string): Promise<BoxRecord[]> {
    return (await getAllBy<BoxRecord>('boxes', 'byBorehole', id)).sort((a, b) => a.boxNo - b.boxNo);
  },
  async cells(id: string): Promise<CellRecord[]> {
    return (await getAllBy<CellRecord>('cells', 'byBorehole', id)).sort((a, b) => a.topDepth - b.topDepth || a.index - b.index);
  },
  async fractures(id: string): Promise<FractureRecord[]> {
    return (await getAllBy<FractureRecord>('fractures', 'byBorehole', id)).sort((a, b) => a.depth - b.depth);
  },
  async litho(id: string): Promise<LithoSegment[]> {
    return (await getAllBy<LithoSegment>('litho', 'byBorehole', id)).sort((a, b) => a.from - b.from);
  },
  async survey(id: string): Promise<SurveyRecord[]> {
    return (await getAllBy<SurveyRecord>('survey', 'byBorehole', id)).sort((a, b) => a.depth - b.depth);
  },
  async rqd(id: string): Promise<RqdInterval[]> {
    return (await getAllBy<RqdInterval>('rqd', 'byBorehole', id)).sort((a, b) => a.from - b.from);
  },
  async job(id: string): Promise<StitchJob | undefined> {
    return get<StitchJob>('jobs', id);
  },
  async savePhoto(key: string, boreholeId: string, blob: Blob, width: number, height: number) {
    await putValue('photos', { key, boreholeId, blob, width, height, bytes: blob.size, createdAt: Date.now() });
  },
  async photo(key: string): Promise<{ key: string; blob: Blob; width: number; height: number } | undefined> {
    return get('photos', key);
  },
  async saveBlob(key: string, blob: Blob, meta: Record<string, unknown> = {}) {
    await putValue('blobs', { key, blob, ...meta, createdAt: Date.now() });
  },
  async blob(key: string): Promise<{ key: string; blob: Blob } | undefined> {
    return get('blobs', key);
  },
  async tile(boreholeId: string, ppm: number, y0: number): Promise<TileRecord | undefined> {
    return get<TileRecord>('tiles', `${boreholeId}@${ppm}@${y0}`);
  },
  async meta<T>(key: string): Promise<T | undefined> {
    const r = await get<{ key: string; value: T }>('meta', key);
    return r?.value;
  },
  async setMeta<T>(key: string, value: T) {
    await putValue('meta', { key, value });
  },
};
