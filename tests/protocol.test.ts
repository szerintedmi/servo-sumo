import { describe, expect, it } from 'vitest';
import { HOUSE } from '../src/core/house.ts';
import { robotXml } from '../src/core/mjcf.ts';
import { newBrain } from '../src/core/policy.ts';
import { SIMPLE_RULES } from '../src/core/rules.ts';
import { type Candidate, DRILL_ES, type EvalJob, Trainer } from '../src/core/training.ts';
import { type Reply, type Request, serve, type WorkerLike, WorkerPool } from '../src/workers/protocol.ts';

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

describe('a real worker', () => {
  /** What browser-worker.ts and node-worker.ts wrap, without the thread. */
  function local(): WorkerLike {
    let reply: (r: Reply) => void;
    const handle = serve(r => reply(r));
    return { post: r => void handle(r), onReply: fn => { reply = fn; }, onError: () => {}, terminate: () => {} };
  }
  const zippy = HOUSE.find(h => h.id === 'zippy')!.design, dozer = HOUSE.find(h => h.id === 'dozer')!.design, motors = robotXml(zippy, 'a').motors, brain = newBrain(motors, 1);
  const spar: EvalJob = { design: zippy, motorIds: motors.map(m => m.id), drill: 'spar', rules: { ...SIMPLE_RULES, timeLimit: 2 },
    sparring: [{ design: dozer, brain: newBrain(robotXml(dozer, 'a').motors, 2) }, { design: zippy, brain }] };

  it('trains a round of sparring against others and its past self', async () => {
    const pool = new WorkerPool([local(), local()]);
    await pool.setJob(spar);
    const t = new Trainer(pool, brain, 3, { ...DRILL_ES.spar, pairs: 4 }), p = await t.step();
    // A fight counts for its result only, from -6 for a fast loss to 6 for a fast win.
    expect(Math.abs(p.score)).toBeLessThanOrEqual(6);
    expect(t.brain()).toMatchObject({ motors: brain.motors, generations: brain.generations + 1 });
  });
  it('scores one brain in many fights the same, however many workers share them', async () => {
    const theta = Float32Array.from(brain.theta), seeds = [1, 2, 3, 4, 5], one = new WorkerPool([local()]), two = new WorkerPool([local(), local()]);
    await Promise.all([one.setJob(spar), two.setJob(spar)]);
    const scores = await one.each(theta, seeds);
    expect(scores).toHaveLength(5); expect(await two.each(theta, seeds)).toEqual(scores);
  });
  it('says so when it is asked to score before it has a job', async () => {
    await expect(new WorkerPool([local()]).score(new Float32Array(3), .1, cands(1), [1])).rejects.toThrow('no training job set');
  });
});
