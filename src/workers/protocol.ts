import { Evaluator, type EvalJob, perturb, type Candidate, type ScorePool } from '../core/training.ts';
import { loadPhysics } from '../core/physics.ts';

type Work = { type: 'job'; job: EvalJob } | { type: 'score'; theta: Float32Array; sigma: number; candidates: Candidate[]; seeds: number[] } | { type: 'each'; theta: Float32Array; seeds: number[] };
export type Request = { id: number } & Work;
export type Reply = { id: number; scores?: number[]; error?: string };

/** The worker's side, shared by browser workers and Node worker threads. */
export function serve(reply: (r: Reply) => void): (r: Request) => Promise<void> {
  let ev: Evaluator | null = null;
  return async r => {
    try {
      if (r.type === 'job') {
        const mj = await loadPhysics();
        ev?.dispose(); ev = null;
        ev = new Evaluator(mj, r.job);
        reply({ id: r.id });
      } else {
        if (!ev) throw new Error('no training job set');
        const e = ev;
        reply({ id: r.id, scores: r.type === 'each' ? e.each(r.theta, r.seeds) : r.candidates.map(c => e.score(perturb(r.theta, r.sigma, c), r.seeds)) });
      }
    } catch (e) { reply({ id: r.id, error: e instanceof Error ? e.message : String(e) }); }
  };
}

export interface WorkerLike { post(r: Request): void; onReply(fn: (r: Reply) => void): void; onError(fn: (e: Error) => void): void; terminate(): void }

/** Spreads scoring over workers, a few candidates at a time so slow workers don't hold up the rest. */
export class WorkerPool implements ScorePool {
  private workers: WorkerLike[];
  private waiting = new Map<number, { ok: (r: Reply) => void; fail: (e: Error) => void }>();
  private nextId = 1;
  constructor(workers: WorkerLike[]) {
    this.workers = workers;
    for (const w of workers) {
      w.onReply(r => { const p = this.waiting.get(r.id); this.waiting.delete(r.id); if (r.error) p?.fail(new Error(r.error)); else p?.ok(r); });
      w.onError(e => this.failAll(e));
    }
  }
  get size() { return this.workers.length; }
  private failAll(e: Error) { for (const p of this.waiting.values()) p.fail(e); this.waiting.clear(); }
  private ask(w: WorkerLike, r: Request): Promise<Reply> {
    return new Promise((ok, fail) => { this.waiting.set(r.id, { ok, fail }); w.post(r); });
  }
  async setJob(job: EvalJob) { await Promise.all(this.workers.map(w => this.ask(w, { id: this.nextId++, type: 'job', job }))); }
  score(theta: Float32Array, sigma: number, candidates: Candidate[], seeds: number[]) {
    return this.share(candidates, some => ({ type: 'score', theta, sigma, candidates: some, seeds }));
  }
  each(theta: Float32Array, seeds: number[]) { return this.share(seeds, some => ({ type: 'each', theta, seeds: some })); }
  private async share<T>(all: T[], request: (some: T[]) => Work): Promise<number[]> {
    const out = new Array<number>(all.length), chunk = Math.max(1, Math.ceil(all.length / this.workers.length / 3));
    let next = 0;
    await Promise.all(this.workers.map(async w => {
      while (next < all.length) {
        const at = next; next += chunk;
        const r = await this.ask(w, { id: this.nextId++, ...request(all.slice(at, at + chunk)) });
        r.scores!.forEach((s, i) => { out[at + i] = s; });
      }
    }));
    return out;
  }
  dispose() { this.workers.forEach(w => w.terminate()); this.failAll(new Error('training stopped')); }
}
