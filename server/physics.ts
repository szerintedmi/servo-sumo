import type { Outcome } from '../src/core/arena.ts';
import type { Design } from '../src/core/design.ts';
import type { Fighter } from '../src/core/match.ts';
import type { Job, Reply } from './fight-worker.ts';

export class Busy extends Error {}

interface Waiting { job: Job; ok(v: Outcome | number): void; fail(e: unknown): void }

/**
 * Runs physics on one other thread, one job at a time, so the site keeps answering. A job that hangs or crashes costs only
 * itself. Jobs in the background wait until nobody else does.
 */
export class Physics {
  private worker: Worker | null = null;
  private queue: Waiting[] = [];
  private background: Waiting[] = [];
  private running = false;
  constructor(private limit = 50, private timeout = 15_000) {}

  fight(fighters: [Fighter, Fighter], seed: number, background = false) { return this.run({ kind: 'fight', fighters, seed }, background) as Promise<Outcome>; }
  weigh(design: Design) { return this.run({ kind: 'weigh', design }) as Promise<number>; }

  private run(job: Job, background = false): Promise<Outcome | number> {
    if (!background && this.queue.length >= this.limit) return Promise.reject(new Busy('The ring is very busy. Try again in a moment.'));
    return new Promise((ok, fail) => { (background ? this.background : this.queue).push({ job, ok, fail }); void this.work(); });
  }
  private async work() {
    if (this.running) return;
    this.running = true;
    for (let w; (w = this.queue.shift() ?? this.background.shift());) await this.one(w.job).then(w.ok, w.fail);
    this.running = false;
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
