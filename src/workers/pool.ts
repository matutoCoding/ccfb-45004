/**
 * Worker 池：按硬件并发度起 N 个 Worker，任务轮转分发。
 */
import type { WorkerRequest, WorkerResponse } from '../workers/imageWorker';

export type WorkerRequestNoId = WorkerRequest extends infer U ? (U extends WorkerRequest ? Omit<U, 'id'> : never) : never;

type Pending = { resolve: (v: WorkerResponse) => void; reject: (e: Error) => void };

export class WorkerPool {
  private workers: Worker[] = [];
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private rr = 0;

  constructor(size?: number) {
    const n = size ?? Math.max(2, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));
    for (let i = 0; i < n; i++) {
      const w = new Worker(new URL('../workers/imageWorker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (ev: MessageEvent<WorkerResponse>) => {
        const msg = ev.data;
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.type === 'error') p.reject(new Error(msg.message));
        else p.resolve(msg);
      };
      w.onerror = (e) => {
        console.error('worker error', e);
      };
      this.workers.push(w);
    }
  }

  request(req: WorkerRequestNoId): Promise<WorkerResponse> {
    const id = this.nextId++;
    const w = this.workers[this.rr++ % this.workers.length];
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      w.postMessage({ ...req, id } as WorkerRequest);
    });
  }

  dispose() {
    for (const w of this.workers) w.terminate();
    this.workers = [];
    this.pending.clear();
  }
}

let singleton: WorkerPool | null = null;
export function workerPool(): WorkerPool {
  if (!singleton) singleton = new WorkerPool();
  return singleton;
}
