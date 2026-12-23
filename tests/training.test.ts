import { describe, expect, it } from 'vitest';
import { HOUSE } from '../src/core/house.ts';
import { lessonPlan, planLeft } from '../src/core/lessons.ts';
import { type Motor, robotXml } from '../src/core/mjcf.ts';
import { loadPhysics } from '../src/core/physics.ts';
import { newBrain } from '../src/core/policy.ts';
import { Rng } from '../src/core/rng.ts';
import { SIMPLE_RULES } from '../src/core/rules.ts';
import { type EvalJob, Evaluator, perturb, type ScorePool, Trainer } from '../src/core/training.ts';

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
  };

  it('closes in on a hidden target', async () => {
    const t = new Trainer(fake, brain, 3);
    for (let g = 0; g < 60; g++) await t.step();
    expect(distance(t.theta)).toBeLessThan(0.6 * distance(brain.theta));
    expect(distance(t.brain('best').theta)).toBeLessThan(0.7 * distance(brain.theta));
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
  const run = async (scores: (n: number) => number[]) => { const t = new Trainer({ setJob: async () => {}, score: async (_t, _s, c) => scores(c.length) }, brain, 1); await t.step(); return t; };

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
    const t = new Trainer({ setJob: async () => {}, score: async (_t, _s, c, seeds) => { met.push(seeds.map(s => s % rivals)); return c.map(() => 0); } }, brain, 3, { pairs: 1, episodes, rivals });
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
