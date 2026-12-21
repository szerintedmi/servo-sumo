import { WorkerPool, type WorkerLike } from './protocol.ts';

/** Leaves two threads for rendering and the rest of the player's computer. */
export function browserPool(size = Math.max(1, Math.min(12, (navigator.hardwareConcurrency || 4) - 2))): WorkerPool {
  return new WorkerPool(Array.from({ length: size }, (): WorkerLike => {
    const w = new Worker(new URL('./browser-worker.ts', import.meta.url), { type: 'module' });
    return {
      post: r => w.postMessage(r), onReply: fn => { w.onmessage = e => fn(e.data); },
      onError: fn => { w.onerror = e => fn(new Error(e.message || 'training worker crashed')); }, terminate: () => w.terminate(),
    };
  }));
}
