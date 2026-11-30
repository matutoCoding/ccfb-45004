/** Worker 池: 并发照片分析, 带背压与进度回调。 */

import type { AnalyzeRequest, AnalyzeResponse } from '../workers/photo.worker';

export interface PoolCell {
  index: number;
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
  exposure: number;
  glareFraction: number;
  contrast: number;
  colorCast: number;
  corners: [number, number][];
}

export interface PoolResult {
  skewDeg: number;
  warn: string[];
  ms: number;
  cells: PoolCell[];
}

export class PhotoPool {
  private workers: Worker[] = [];
  private idle: Worker[] = [];
  private queue: { msg: AnalyzeRequest; resolve: (r: AnalyzeResponse) => void; reject: (e: Error) => void }[] = [];
  private seq = 1;
  private inflight = new Map<number, { resolve: (r: AnalyzeResponse) => void; reject: (e: Error) => void }>();

  constructor(size = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1))) {
    for (let i = 0; i < size; i++) {
      const w = new Worker(new URL('../workers/photo.worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (ev: MessageEvent<AnalyzeResponse>) => {
        const r = ev.data;
        const pending = this.inflight.get(r.id);
        this.inflight.delete(r.id);
        this.idle.push(w);
        if (pending) {
          if (r.ok) pending.resolve(r);
          else pending.reject(new Error(r.error || 'worker failed'));
        }
        this.drain();
      };
      w.onerror = (e) => {
        // 丢弃该 worker 当前任务
        console.error('photo worker error', e.message);
      };
      this.workers.push(w);
      this.idle.push(w);
    }
  }

  private drain() {
    while (this.idle.length && this.queue.length) {
      const w = this.idle.pop()!;
      const job = this.queue.shift()!;
      this.inflight.set(job.msg.id, { resolve: job.resolve, reject: job.reject });
      w.postMessage(job.msg, [job.msg.rgba.buffer]);
    }
  }

  analyze(rgba: Uint8ClampedArray, width: number, height: number, outW?: number, outH?: number): Promise<AnalyzeResponse> {
    const id = this.seq++;
    const msg: AnalyzeRequest = { id, type: 'analyze', rgba, width, height, outW, outH };
    return new Promise<AnalyzeResponse>((resolve, reject) => {
      this.queue.push({ msg, resolve, reject });
      this.drain();
    });
  }

  destroy() {
    for (const w of this.workers) w.terminate();
    this.workers = [];
    this.idle = [];
    this.queue = [];
    this.inflight.clear();
  }
}
