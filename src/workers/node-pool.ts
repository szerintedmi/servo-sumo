import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { WorkerPool, type WorkerLike } from './protocol.ts';

/** `file`: what each thread runs. The agent kit is a single file, so it passes itself. */
export function nodePool(size = Math.max(1, availableParallelism() - 2), file = new URL('./node-worker.ts', import.meta.url)): WorkerPool {
  return new WorkerPool(Array.from({ length: size }, (): WorkerLike => {
    const w = new Worker(file);
    return { post: r => w.postMessage(r), onReply: fn => { w.on('message', fn); }, onError: fn => { w.on('error', fn); }, terminate: () => void w.terminate() };
  }));
}
