import { describe, expect, it } from 'vitest';
import type { Candidate } from '../src/core/training.ts';
import { type Reply, type Request, type WorkerLike, WorkerPool } from '../src/workers/protocol.ts';

interface Fake extends WorkerLike { seen: Request[]; terminated: boolean; crash(e: Error): void }
/** Scores each candidate with its seed. `respond` returning null leaves the request unanswered. */
function fake(delay = 0, respond: (r: Request) => Reply | null = r => ({ id: r.id, ...(r.type === 'score' && { scores: r.candidates.map(c => c.seed!) }) })): Fake {
  let reply: (r: Reply) => void, fail: (e: Error) => void;
  const w: Fake = {
    seen: [], terminated: false,
    post: r => { w.seen.push(r); const out = respond(r); if (out) setTimeout(() => reply(out), delay); },
    onReply: fn => { reply = fn; }, onError: fn => { fail = fn; }, terminate: () => { w.terminated = true; }, crash: e => fail(e),
  };
  return w;
}
const cands = (n: number): Candidate[] => Array.from({ length: n }, (_, i) => ({ seed: i, sign: 1 }));
const score = (p: WorkerPool, n: number) => p.score(new Float32Array(3), 0.1, cands(n), [1]);
const job = {} as Parameters<WorkerPool['setJob']>[0];

describe('WorkerPool', () => {
  it('returns scores in candidate order although workers finish out of order', async () => {
    const workers = [fake(6), fake(1), fake(3)];
    const pool = new WorkerPool(workers);
    await pool.setJob(job);
    expect(await score(pool, 20)).toEqual(cands(20).map(c => c.seed));
    for (const w of workers) expect(w.seen.filter(r => r.type === 'score').length).toBeGreaterThan(0);
  });

  it('copes with fewer candidates than workers', async () => {
    const pool = new WorkerPool([fake(), fake(), fake(), fake()]);
    expect(await score(pool, 2)).toEqual([0, 1]);
    expect(await score(pool, 0)).toEqual([]);
  });

  it('rejects when a worker replies with an error', async () => {
    const pool = new WorkerPool([fake(), fake(0, r => ({ id: r.id, error: 'physics rejected the robot' }))]);
    await expect(pool.setJob(job)).rejects.toThrow('physics rejected the robot');
    await expect(score(pool, 8)).rejects.toThrow('physics rejected the robot');
  });

  it('rejects pending work when a worker crashes', async () => {
    const silent = fake(0, () => null);
    const pool = new WorkerPool([silent]);
    const pending = expect(score(pool, 4)).rejects.toThrow('boom');
    silent.crash(new Error('boom'));
    await pending;
  });

  it('rejects pending work and terminates workers on dispose', async () => {
    const workers = [fake(0, () => null), fake(0, () => null)];
    const pool = new WorkerPool(workers);
    const pending = expect(score(pool, 4)).rejects.toThrow('training stopped');
    pool.dispose();
    await pending;
    expect(workers.every(w => w.terminated)).toBe(true);
  });
});
