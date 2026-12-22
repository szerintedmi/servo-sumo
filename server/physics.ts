import type { Outcome } from '../src/core/arena.ts';
import type { Design } from '../src/core/design.ts';
import type { Fighter } from '../src/core/match.ts';
import type { Job, Reply } from './fight-worker.ts';

export class Busy extends Error {}

/** Runs physics on one other thread, one job at a time, so the site keeps answering. A job that hangs or crashes costs only itself. */
export class Physics {
  private worker: Worker | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  constructor(private limit = 50, private timeout = 15_000) {}

  fight(fighters: [Fighter, Fighter], seed: number) { return this.run({ kind: 'fight', fighters, seed }) as Promise<Outcome>; }
  weigh(design: Design) { return this.run({ kind: 'weigh', design }) as Promise<number>; }

  private run(job: Job): Promise<Outcome | number> {
    if (this.waiting >= this.limit) return Promise.reject(new Busy('The ring is very busy. Try again in a moment.'));
    this.waiting++;
    const p = this.tail.then(() => this.one(job)).finally(() => { this.waiting--; });
    this.tail = p.catch(() => {});
    return p;
  }
  private one(job: Job): Promise<Outcome | number> {
    const w = (this.worker ??= new Worker(new URL('./fight-worker.ts', import.meta.url).href));
    return new Promise((ok, fail) => {
      const kill = (why: string) => { clearTimeout(timer); w.terminate(); this.worker = null; fail(new Error(why)); };
      const timer = setTimeout(() => kill('physics took too long'), this.timeout);
      w.onerror = e => kill(`physics crashed: ${e.message}`);
      w.onmessage = (e: MessageEvent<Reply>) => { clearTimeout(timer); if (e.data.ok) ok(e.data.value); else fail(new Error(e.data.error)); };
      w.postMessage(job);
    });
  }
  stop() { this.worker?.terminate(); this.worker = null; }
}
