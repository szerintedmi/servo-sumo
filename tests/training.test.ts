import { describe, expect, it } from 'vitest';
import { HOUSE } from '../src/core/house.ts';
import { compare, FIRST_FIGHTS, lead, verdict } from '../src/core/keep.ts';
import { lessonPlan, planLeft, teach } from '../src/core/lessons.ts';
import { type Motor, robotXml } from '../src/core/mjcf.ts';
import { loadPhysics } from '../src/core/physics.ts';
import { newBrain } from '../src/core/policy.ts';
import { Rng } from '../src/core/rng.ts';
import { SIMPLE_RULES } from '../src/core/rules.ts';
import { Average, type EvalJob, Evaluator, perturb, type ScorePool, Trainer } from '../src/core/training.ts';

const oneMotor: Motor[] = [{ id: 'fl.roll', joint: 'a|fl|roll', kind: 'spin', lo: -1, hi: 1 }];
const zippy = HOUSE.find(h => h.id === 'zippy')!.design;
const zippyMotors = robotXml(zippy, 'a').motors;
const moveJob: EvalJob = {
  design: zippy, motorIds: zippyMotors.map(m => m.id), drill: 'move', sparring: [],
  rules: { ...SIMPLE_RULES, timeLimit: 4 },
};

describe('perturb', () => {
  const theta = Float32Array.from({ length: 100 }, (_, i) => i / 100);

  it('is symmetric around theta, reproducible and leaves theta alone', () => {
    const before = theta.slice();
    const plus = perturb(theta, 0.1, { seed: 4, sign: 1 }), minus = perturb(theta, 0.1, { seed: 4, sign: -1 });
    expect(plus).not.toEqual(theta);
    plus.forEach((v, i) => expect((v + minus[i]) / 2).toBeCloseTo(theta[i], 5));
    expect(perturb(theta, 0.1, { seed: 4, sign: 1 })).toEqual(plus);
    expect(perturb(theta, 0.1, { seed: null, sign: 1 })).toEqual(theta);
    expect(theta).toEqual(before);
  });
});

describe('Trainer', () => {
  const brain = newBrain(oneMotor, 1);
  const rng = new Rng(2);
  const target = brain.theta.map(x => x + rng.normal() * 0.5);
  const distance = (t: ArrayLike<number>) => Math.hypot(...target.map((x, i) => x - t[i]));
  const fake: ScorePool = {
    setJob: async () => {},
    score: async (theta, sigma, candidates) => candidates.map(c => -distance(perturb(theta, sigma, c))),
    each: async (theta, seeds) => seeds.map(() => -distance(theta)),
  };

  it('closes in on a hidden target', async () => {
    const t = new Trainer(fake, brain, 3);
    for (let g = 0; g < 60; g++) await t.step();
    expect(distance(t.theta)).toBeLessThan(0.6 * distance(brain.theta));
  });

  it('saves a brain with a bumped version and the generations added', async () => {
    const t = new Trainer(fake, { ...brain, version: 2, generations: 10 }, 3, { pairs: 2 });
    await t.step();
    await t.step();
    expect(t.brain()).toMatchObject({ motors: ['fl.roll'], version: 3, generations: 12 });
    expect(t.brain().theta).toHaveLength(brain.theta.length);
  });
});

describe('Evaluator', () => {
  it('scores the same brain and seeds identically, also in a fresh evaluator', async () => {
    const mj = await loadPhysics();
    const theta = perturb(newBrain(zippyMotors, 1).theta, 0.3, { seed: 9, sign: 1 });
    const a = new Evaluator(mj, moveJob), b = new Evaluator(mj, moveJob);
    const first = a.score(theta, [1, 2]);
    expect(Number.isFinite(first)).toBe(true);
    expect(a.score(theta, [1, 2])).toBe(first);
    expect(b.score(theta, [1, 2])).toBe(first);
    a.dispose();
    b.dispose();
  });

  it('cannot spar without partners', async () => {
    const mj = await loadPhysics();
    expect(() => new Evaluator(mj, { ...moveJob, drill: 'spar' })).toThrow(/partner/);
  });

  it('improves a real robot in a very short training', async () => {
    const ev = new Evaluator(await loadPhysics(), moveJob);
    const pool: ScorePool = {
      setJob: async () => {},
      score: async (theta, sigma, candidates, seeds) => candidates.map(c => ev.score(perturb(theta, sigma, c), seeds)),
      each: async (theta, seeds) => ev.each(theta, seeds),
    };
    const start = newBrain(zippyMotors, 1);
    const t = new Trainer(pool, start, 5, { pairs: 8, episodes: 2 });
    for (let g = 0; g < 12; g++) await t.step();
    const unseen = [101, 102, 103, 104, 105, 106];
    expect(ev.score(t.theta, unseen)).toBeGreaterThan(ev.score(start.theta, unseen) + 0.3);
    ev.dispose();
  });
});

describe('ties', () => {
  const brain = { motors: [], theta: Array<number>(100).fill(0), version: 0, generations: 0 };
  const run = async (scores: (n: number) => number[]) => { const t = new Trainer({ setJob: async () => {}, score: async (_t, _s, c) => scores(c.length), each: async () => [] }, brain, 1); await t.step(); return t; };

  it('learns nothing when every candidate scores the same', async () => {
    expect(Array.from((await run(n => Array(n).fill(5))).theta)).toEqual(brain.theta);
  });
  it('still follows a candidate that does better', async () => {
    expect(Array.from((await run(n => Array.from({ length: n }, (_, i) => +(i === 0)))).theta)).not.toEqual(brain.theta);
  });
});

describe('planLeft', () => {
  const plan = lessonPlan('auto', Infinity);
  it('goes on in the middle of a drill, and after the basics', () => {
    expect(planLeft(plan, 0)).toEqual(plan);
    expect(planLeft(plan, 15)).toEqual([['move', 25], ['push', 40], ['spar', Infinity]]);
    expect(planLeft(plan, 40)).toEqual([['push', 40], ['spar', Infinity]]);
    expect(planLeft(plan, 55)).toEqual([['push', 25], ['spar', Infinity]]);
    expect(planLeft(plan, 500)).toEqual([['spar', Infinity]]);
  });
});

describe('sparring partners', () => {
  const brain = { motors: [], theta: Array<number>(10).fill(0), version: 0, generations: 0 };
  /** Who comes up in each round. */
  async function rounds(rivals: number, episodes: number, n: number) {
    const met: number[][] = [];
    const t = new Trainer({ setJob: async () => {}, score: async (_t, _s, c, seeds) => { met.push(seeds.map(s => s % rivals)); return c.map(() => 0); }, each: async () => [] }, brain, 3, { pairs: 1, episodes, rivals });
    for (let i = 0; i < n; i++) await t.step();
    return met;
  }
  it('are all different within a round, and get equally many turns', async () => {
    const met = await rounds(12, 5, 24), turns = Array.from({ length: 12 }, (_, i) => met.flat().filter(x => x === i).length);
    for (const r of met) expect(new Set(r).size).toBe(5);
    expect(turns).toEqual(Array(12).fill(10));
  });
  it('repeat evenly when there are fewer than fights in a round', async () => {
    for (const r of await rounds(2, 5, 6)) expect(Math.abs(r.filter(x => x).length - 2.5)).toBeLessThanOrEqual(1.5);
    expect((await rounds(1, 3, 1))[0]).toEqual([0, 0, 0]);
  });
});

describe('Average', () => {
  it('counts the first score no more than the others, and says how far off it may be', () => {
    const a = new Average().add(4);
    expect(a.error).toBe(Infinity);
    a.add(1).add(1).add(2);
    expect(a.value).toBeCloseTo(2);
    // Four scores with a standard deviation of 1.41.
    expect(a.error).toBeCloseTo(Math.sqrt(2) / 2);
    for (let i = 0; i < 60; i++) a.add(1);
    expect(a.value).toBeCloseTo(1, 2);
  });
});

describe('which brain is kept', () => {
  const brain = { motors: [], theta: Array<number>(20).fill(0), version: 3, generations: 50 };
  /** Fights won by chance: `level` is how good a brain really is, from its weights. `centre` is what a round says about it. */
  function world(level: (theta: ArrayLike<number>) => number, centre: (round: number) => number) {
    let round = 0;
    const checks: number[][] = [], pool: ScorePool = {
      setJob: async () => {},
      score: async (_t, _s, c) => { round++; return c.map(x => (x.seed === null ? centre(round) : x.sign * (x.seed % 7))); },
      each: async (theta, seeds) => { checks.push(seeds); return seeds.map(s => (new Rng(s).next() < level(theta) ? 5 : -5)); },
    };
    return { pool, checks };
  }
  const moved = (theta: ArrayLike<number>) => Array.from(theta).some(x => x !== 0);
  async function train(pool: ScorePool, rounds: number, plan: Parameters<typeof teach>[1]['plan'] = [['spar', rounds]], gone = () => false) {
    const saved: [number, number][] = [], told: { back: boolean; kept: number; generations: number }[] = [];
    await teach(pool, { design: zippy, brain, plan, sparring: Array(4).fill({ design: zippy, brain }) }, {
      stopped: () => false, gone, lap() {}, keep: (b, round) => { saved.push([round, b.generations]); }, checked: (c, b, kept) => { told.push({ back: c.back, kept, generations: b.generations }); },
    });
    return { saved, told };
  }

  it('is the newest after a lucky first round', async () => {
    const { pool, checks } = world(t => (moved(t) ? .45 : .4), r => (r === 1 ? 4 : 1));
    expect(await train(pool, 25)).toEqual({ saved: [[10, 60], [20, 70], [25, 75]], told: [{ back: false, kept: 25, generations: 75 }] });
    expect(checks).toHaveLength(2);
  });
  it('is the one from before if training made it worse, whatever its scores say', async () => {
    const { pool, checks } = world(t => (moved(t) ? .2 : .5), r => r);
    expect((await train(pool, 25)).told).toEqual([{ back: true, kept: 0, generations: 50 }]);
    // Both brains play the same fights, against everyone equally often.
    expect(checks[1]).toEqual(checks[0]); expect(checks[3]).toEqual(checks[2]);
    expect(new Set(checks.flat()).size).toBe(2 * FIRST_FIGHTS);
    for (const i of [0, 1, 2, 3]) expect(checks[0].filter(s => s % 4 === i)).toHaveLength(FIRST_FIGHTS / 4);
  });
  it('is judged by the last drill only, and goes back to where that began', async () => {
    let calls = 0;
    const { pool, checks } = world(() => (calls++ % (2 * FIRST_FIGHTS) < FIRST_FIGHTS ? 1 : 0), () => 0);
    expect((await train(pool, 0, [['move', 6], ['spar', 8]])).told).toEqual([{ back: true, kept: 6, generations: 56 }]);
    expect(checks).toHaveLength(4);
  });
  it('is not checked after a few rounds, or when nothing can be saved any more', async () => {
    const { pool, checks } = world(() => 0, () => 0);
    expect((await train(pool, 4)).told).toEqual([]);
    expect((await train(pool, 9, undefined, () => true)).told).toEqual([]);
    expect(checks).toEqual([]);
  });
  it('is the newest if both do the same, after one set of fights', async () => {
    const { pool } = world(() => .5, () => 0), c = await compare(pool, 'spar', 4, brain, brain);
    expect(c).toMatchObject({ fights: FIRST_FIGHTS, clear: false, back: false }); expect(c.now).toBe(c.before);
    expect(verdict(c, 75, 75)).toMatch(/too close to call/);
    expect(verdict({ ...c, back: true, clear: true }, 50, 75)).toMatch(/worse.*round 50 was kept, not the one from round 75/);
  });
  it('is judged by fights won, not by how fast', async () => {
    let calls = 0;
    // Everybody wins, but the newest takes longer. Then draws against losses, which do count.
    expect(await compare({ each: async (_t, seeds) => seeds.map((_, i) => (calls++ < FIRST_FIGHTS ? 6 : 4) - i / 1000) }, 'spar', 4, brain, brain)).toMatchObject({ before: 160, now: 160, clear: false, back: false });
    calls = 0;
    expect(await compare({ each: async (_t, seeds) => seeds.map((_, i) => (i % 2 ? 5 : calls++ % FIRST_FIGHTS < FIRST_FIGHTS / 2 ? 0 : -5)) }, 'spar', 4, brain, brain)).toMatchObject({ fights: 320, before: 240, now: 160, back: true });
  });
  it('is still checked when another computer takes over, against the brain the drill began with', async () => {
    const { pool, checks } = world(t => (moved(t) ? .2 : .5), () => 0), jobs: string[] = [];
    pool.setJob = async j => { jobs.push(j.drill); };
    const newest = { ...brain, theta: brain.theta.map(() => 1), generations: 70 }, base = { design: zippy, brain: newest, plan: [['move', 10], ['spar', 20]] as Parameters<typeof teach>[1]['plan'], sparring: Array(4).fill({ design: zippy, brain }) };
    const resume = async (done: number, round = 10) => {
      const told: unknown[] = [];
      await teach(pool, { ...base, done, began: { brain, round } }, { stopped: () => false, lap() {}, keep() {}, checked: (c, b, kept) => { told.push([c.back, b.generations, kept]); } });
      return told;
    };
    // After the last round, and three rounds before it.
    expect(await resume(30)).toEqual([[true, 50, 10]]); expect(jobs).toEqual(['spar']);
    expect(await resume(27)).toEqual([[true, 50, 10]]);
    // What is known about an earlier drill says nothing about this one.
    checks.length = 0;
    expect(await resume(30, 0)).toEqual([]); expect(checks).toEqual([]);
  });
  it('says so if going back fails, also when training was stopped', async () => {
    const { pool } = world(t => (moved(t) ? .2 : .5), () => 0);
    let round = 0;
    await expect(teach(pool, { design: zippy, brain, plan: [['spar', 99]], sparring: Array(4).fill({ design: zippy, brain }) }, {
      stopped: () => round >= 6, lap: l => { round = l.round; }, keep() {}, checked: c => { if (c.back) throw new Error('disk full'); },
    })).rejects.toThrow('disk full');
  });
  it('needs differences that are not down to luck', () => {
    expect(lead([1, 1, 1, 0], [0, 0, 0, 0])).toBeCloseTo(3);
    expect(lead([0, 0, 0, 0], [1, 1, 1, 0])).toBeCloseTo(-3);
    expect(lead([1, 0], [1, 0])).toBe(0);
  });
});
