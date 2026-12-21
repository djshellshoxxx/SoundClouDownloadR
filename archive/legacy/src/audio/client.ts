import type { WorkerRequest, WorkerResponse } from './protocol';

type Distribute<T> = T extends unknown ? Omit<T, 'id'> : never;

/** One job at a time. cancel() terminates the worker, so CPU/memory stop immediately. */
export class AudioWorkerClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending: { id: number; resolve: (r: WorkerResponse) => void; reject: (e: Error) => void } | null = null;
  private onProgress: ((stage: string) => void) | null = null;

  private ensure(): Worker {
    if (!this.worker) {
      const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (e: MessageEvent<WorkerResponse>) => {
        const m = e.data;
        if (m.type === 'progress') {
          if (this.pending?.id === m.id) this.onProgress?.(m.stage);
          return;
        }
        if (this.pending?.id === m.id) {
          const p = this.pending;
          this.pending = null;
          this.onProgress = null;
          p.resolve(m);
        }
      };
      w.onerror = () => this.fail(new Error('The audio worker crashed.'));
      this.worker = w;
    }
    return this.worker;
  }

  private fail(err: Error): void {
    const p = this.pending;
    this.pending = null;
    this.onProgress = null;
    this.worker?.terminate();
    this.worker = null;
    p?.reject(err);
  }

  run(req: Distribute<WorkerRequest>, transfer: Transferable[], onProgress: (stage: string) => void): Promise<WorkerResponse> {
    if (this.pending) return Promise.reject(new Error('Another operation is running.'));
    const id = this.nextId++;
    this.onProgress = onProgress;
    return new Promise((resolve, reject) => {
      this.pending = { id, resolve, reject };
      try {
        const w = this.ensure();
        w.postMessage({ ...req, id }, transfer);
      } catch (err) {
        this.fail(err instanceof Error ? err : new Error('Could not start the audio worker.'));
      }
    });
  }

  cancel(): void {
    this.fail(new Error('Cancelled.'));
  }
}
