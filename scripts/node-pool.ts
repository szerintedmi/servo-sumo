import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { WorkerPool, type WorkerLike } from '../src/workers/protocol.ts';

export function nodePool(size = Math.max(1, availableParallelism() - 2)): WorkerPool {
  return new WorkerPool(Array.from({ length: size }, (): WorkerLike => {
    const w = new Worker(new URL('./node-worker.ts', import.meta.url));
    return { post: r => w.postMessage(r), onReply: fn => { w.on('message', fn); }, onError: fn => { w.on('error', fn); }, terminate: () => void w.terminate() };
  }));
}
