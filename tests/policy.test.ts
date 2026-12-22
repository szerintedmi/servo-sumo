import { describe, expect, it } from 'vitest';
import type { Motor } from '../src/core/mjcf.ts';
import { adaptBrain, BASE_OBS, type Brain, type Net, newBrain, paramCount, Policy } from '../src/core/policy.ts';
import { Rng } from '../src/core/rng.ts';

const motors = (...ids: string[]): Motor[] => ids.map(id => ({ id, joint: `a|${id}`, kind: 'servo', lo: -1, hi: 1 }));
/** Every weight non-zero, so a misplaced one shows up in the outputs. */
function randomBrain(ms: Motor[], seed: number): Brain {
  const rng = new Rng(seed);
  return { ...newBrain(ms, seed), theta: Array.from({ length: paramCount(ms.length) }, () => rng.normal() * 0.3), version: 3, generations: 7 };
}
/** Actions by motor id, with each motor's two observations taken from `seen` (zero when absent). */
function act(brain: Brain, seen: string[]): Record<string, number> {
  const p = new Policy(brain.motors.length, brain.theta), rng = new Rng(99);
  for (let i = 0; i < BASE_OBS; i++) p.obs[i] = rng.range(-1, 1);
  brain.motors.forEach((id, k) => {
    if (!seen.includes(id)) return;
    const own = new Rng([...id].reduce((s, c) => s * 31 + c.charCodeAt(0), 7));
    p.obs[BASE_OBS + 2 * k] = own.range(-1, 1);
    p.obs[BASE_OBS + 2 * k + 1] = own.range(-1, 1);
  });
  const out = p.step();
  return Object.fromEntries(brain.motors.map((id, k) => [id, out[k]]));
}

describe('brains', () => {
  it('newBrain has paramCount weights that a Policy accepts', () => {
    for (const n of [1, 4, 12]) {
      const b = newBrain(motors(...Array.from({ length: n }, (_, i) => `m${i}`)), 1);
      expect(b.theta).toHaveLength(paramCount(n));
      expect(() => new Policy(n, b.theta)).not.toThrow();
    }
  });

  it('is reproducible from its seed', () => {
    expect(newBrain(motors('a', 'b'), 5)).toEqual(newBrain(motors('a', 'b'), 5));
    expect(newBrain(motors('a', 'b'), 5).theta).not.toEqual(newBrain(motors('a', 'b'), 6).theta);
  });

  it('rejects the wrong number of weights', () => {
    expect(() => new Policy(2, new Array(paramCount(2) - 1).fill(0))).toThrow();
    expect(() => new Policy(3, newBrain(motors('a', 'b'), 1).theta)).toThrow();
  });

  it('keeps actions within [-1, 1] even for huge weights and inputs', () => {
    const rng = new Rng(3), p = new Policy(4, Array.from({ length: paramCount(4) }, () => rng.normal() * 50));
    for (let k = 0; k < 20; k++) {
      p.obs.forEach((_, i) => { p.obs[i] = rng.range(-5, 5); });
      for (const u of p.step()) expect(Math.abs(u)).toBeLessThanOrEqual(1);
    }
  });
});

describe('adaptBrain', () => {
  const two = motors('fl.roll', 'fr.roll');
  const brain = randomBrain(two, 11);
  const ids = two.map(m => m.id);

  it('returns the same brain for an unchanged body', () => {
    expect(adaptBrain(brain, motors(...ids), 1)).toBe(brain);
  });

  it('keeps the old motors acting the same when a motor is added', () => {
    const grown = adaptBrain(brain, motors('fl.roll', 'front.flip', 'fr.roll'), 1);
    expect(grown.theta).toHaveLength(paramCount(3));
    expect([grown.version, grown.generations]).toEqual([3, 7]);
    const before = act(brain, ids), after = act(grown, ids);
    for (const id of ids) expect(after[id]).toBeCloseTo(before[id], 10);
    expect(after['front.flip']).toBe(0);
  });

  it('keeps the other motors when one is removed and added back', () => {
    const three = motors('fl.roll', 'front.flip', 'fr.roll'), full = randomBrain(three, 12);
    const without = adaptBrain(full, two, 1);
    const back = adaptBrain(without, three, 2);
    // Without the flipper's inputs the survivors act as they did with all three.
    const before = act(full, ids);
    for (const b of [without, back]) {
      const after = act(b, ids);
      for (const id of ids) expect(after[id]).toBeCloseTo(before[id], 10);
    }
    expect(act(back, ids)['front.flip']).toBe(0);
  });
});

describe('other network shapes', () => {
  const nets: Net[] = [
    { hidden: [], activation: 'tanh', memory: 0 }, { hidden: [], activation: 'tanh', memory: 3 }, { hidden: [16], activation: 'tanh', memory: 0 },
    { hidden: [8, 5], activation: 'relu', memory: 0 }, { hidden: [7, 6, 4], activation: 'tanh', memory: 2 },
  ];
  const ms = motors('a', 'b', 'c');
  const random = (net: Net, m = ms): Brain => { const rng = new Rng(4); return { ...newBrain(m, 1, true, net), theta: Array.from({ length: paramCount(m.length, net) }, () => rng.normal() * .2), version: 1 }; };
  /** The network as kit/agents.md describes it, written without looking at Policy. */
  function byTheGuide(theta: number[], net: Net, M: number, seen: number[][]): number[][] {
    const N = BASE_OBS + 2 * M + net.memory, A = M + net.memory, f = net.activation === 'relu' ? (x: number) => Math.max(0, x) : Math.tanh;
    let at = 0, memory = new Array<number>(net.memory).fill(0);
    const matrix = (rows: number, cols: number) => Array.from({ length: rows }, () => theta.slice(at, at += cols));
    const times = (w: number[][], v: number[]) => w.map(r => r.reduce((s, x, i) => s + x * v[i], 0));
    const layers = net.hidden.map((u, i) => matrix(u, i ? 1 + net.hidden[i - 1] : N)), V = matrix(A, net.hidden.at(-1) ?? 0), D = matrix(A, N);
    expect(at).toBe(theta.length - 1);
    return seen.map(obs => {
      const x = [...obs, ...memory];
      let h: number[] = [];
      layers.forEach((w, i) => { h = times(w, i ? [1, ...h] : x).map(f); });
      const direct = times(D, x), y = times(V, h).map((v, i) => Math.tanh(v + direct[i]));
      memory = y.slice(M);
      return y.slice(0, M);
    });
  }
  it('compute what the guide says, step after step', () => {
    const rng = new Rng(5), seen = Array.from({ length: 4 }, () => Array.from({ length: BASE_OBS + 6 }, () => rng.range(-1, 1)));
    for (const net of nets) {
      const b = random(net), p = new Policy(3, b.theta, net), want = byTheGuide(b.theta, net, 3, seen);
      seen.forEach((obs, t) => { p.obs.set(obs); p.step().forEach((v, i) => expect(v).toBeCloseTo(want[t][i], 10)); });
    }
  });
  it('forget when a new fight starts', () => {
    const net = nets[4], p = new Policy(3, random(net).theta, net);
    p.obs.fill(.5); const first = [...p.step()];
    expect([...p.step()]).not.toEqual(first);
    p.reset(); expect([...p.step()]).toEqual(first);
  });
  it('survive a rebuild: motors that stay act as before', () => {
    for (const net of nets) {
      const b = random(net), moved = adaptBrain(b, motors('c', 'new', 'a'), 1);
      expect(moved.net).toEqual(net);
      const p = new Policy(3, b.theta, net), q = new Policy(3, moved.theta, net);
      // The lost and the new motor report nothing, so only the kept weights matter.
      const see = (x: Policy, a: number, c: number) => { for (let i = 0; i < BASE_OBS; i++) x.obs[i] = Math.sin(i); x.obs.set([.3, -.2], BASE_OBS + 2 * a); x.obs.set([.7, .1], BASE_OBS + 2 * c); };
      see(p, 0, 2); see(q, 2, 0);
      for (let t = 0; t < 3; t++) { const y = p.step(), z = q.step(); expect(z[2]).toBeCloseTo(y[0], 10); expect(z[0]).toBeCloseTo(y[2], 10); }
    }
  });
});
