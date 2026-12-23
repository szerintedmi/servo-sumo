import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Arena, type Opponent } from '../src/core/arena.ts';
import type { Design } from '../src/core/design.ts';
import { HOUSE } from '../src/core/house.ts';
import { type Fighter, Match } from '../src/core/match.ts';
import { robotXml } from '../src/core/mjcf.ts';
import { loadPhysics, type Mujoco } from '../src/core/physics.ts';
import { BASE_OBS, newBrain, paramCount, Policy } from '../src/core/policy.ts';
import { Rng } from '../src/core/rng.ts';
import { CONTROL_DT, type Rules, SIMPLE_RULES } from '../src/core/rules.ts';

let mj: Mujoco;
const open: { dispose(): void }[] = [];
beforeAll(async () => { mj = await loadPhysics(); });
afterEach(() => { open.splice(0).forEach(x => x.dispose()); });

const design = (id: string) => HOUSE.find(h => h.id === id)!.design;
const rules = (over: Partial<Rules> = {}): Rules => ({ ...SIMPLE_RULES, ...over });
function arena(a: Design, b: Opponent, r = rules()) {
  const x = new Arena(mj, a, b, r);
  open.push(x);
  return x;
}
const pair = (r = rules(), id = 'dozer') => arena(design(id), { kind: 'robot', design: design(id) }, r);
/** Moves a robot on the floor plane, keeping its height and heading. */
function place(a: Arena, side: 'a' | 'b', x: number, y: number) {
  const at = a.model.jnt_qposadr[mj.mj_name2id(a.model, 3, `${side}|root`)];
  a.data.qpos[at] = x;
  a.data.qpos[at + 1] = y;
}
function finish(a: Arena) {
  for (let i = 0; i < 2000 && !a.outcome; i++) a.step(null, null);
  return a.outcome!;
}
/** A brain with all weights random, so the robot actually moves. */
function fighter(id: string, seed: number): Fighter {
  const motors = robotXml(design(id), 'a').motors, rng = new Rng(seed);
  return { design: design(id), brain: { ...newBrain(motors, seed), theta: Array.from({ length: paramCount(motors.length) }, () => rng.normal() * 0.5) } };
}

describe('arena', () => {
  it('spawns every built-in robot on the floor, upright while idle for 1 s', () => {
    for (const { id, design: d } of HOUSE) {
      const a = arena(d, { kind: 'none' });
      a.reset(1);
      const z0 = a.pose(0).z;
      for (let i = 0; i < 1 / CONTROL_DT; i++) a.step(null, null);
      expect(a.outcome, id).toBeNull();
      expect(a.data.ncon, id).toBeGreaterThan(0);
      expect(a.pose(0).up, id).toBeGreaterThan(0.8);
      // It settles rather than falling from height, sinking or being launched.
      expect(Math.abs(a.pose(0).z - z0), id).toBeLessThan(0.07);
      expect(a.pose(0).z, id).toBeGreaterThan(0);
    }
  });

  it('replays a fight exactly from its seed and differs for another seed', () => {
    const fight = (seed: number) => {
      const m = new Match(mj, fighter('dozer', 1), fighter('crab', 2), seed, rules({ timeLimit: 3 }));
      open.push(m);
      const outcome = m.run();
      return { outcome, a: { ...m.arena.pose(0) }, b: { ...m.arena.pose(1) } };
    };
    const first = fight(7);
    expect(fight(7)).toEqual(first);
    const other = fight(8);
    expect([other.a, other.b]).not.toEqual([first.a, first.b]);
  });

  it.each([['a', 1], ['b', 0]] as const)('robot %s outside the ring loses', (side, winner) => {
    const a = pair();
    a.reset(1);
    place(a, side, SIMPLE_RULES.ringRadius + 0.3, 0);
    a.step(null, null);
    expect(a.outcome).toMatchObject({ winner, reason: 'ring-out' });
  });

  it('decides by time when nobody leaves', () => {
    const a = pair(rules({ timeLimit: 0.4, onTimeout: 'draw' }));
    a.reset(1);
    const o = finish(a);
    expect(o).toMatchObject({ winner: null, reason: 'time' });
    expect(o.time).toBeCloseTo(0.4, 6);
  });

  it.each([[0.1, 0.5, 0], [0.5, 0.1, 1], [0.3, 0.31, null]] as const)("'centre' timeout with robots at %f and %f", (ra, rb, winner) => {
    const a = pair(rules({ timeLimit: 0.2, onTimeout: 'centre', centreMargin: 0.05 }));
    a.reset(1);
    place(a, 'a', ra, 0);
    place(a, 'b', -rb, 0);
    expect(finish(a)).toMatchObject({ winner, reason: 'time' });
  });

  it('shrinks the legal radius linearly down to shrinkTo', () => {
    const a = pair(rules({ ringRadius: 0.9, timeLimit: 15, shrinkStart: 5, shrinkTo: 0.3 }));
    const at = (t: number) => { a.time = t; return a.radius(); };
    expect(at(0)).toBe(0.9);
    expect(at(5)).toBe(0.9);
    expect(at(7.5)).toBeCloseTo(0.75, 9);
    expect(at(10)).toBeCloseTo(0.6, 9);
    expect(at(15)).toBeCloseTo(0.3, 9);
    expect(at(20)).toBeCloseTo(0.3, 9);
  });

  describe('breakage', () => {
    const tough = () => arena(design('dozer'), { kind: 'robot', design: design('dozer') }, rules({ breakForce: 100 }));
    /** Slams b into a, over and over, until something gives. */
    function crash(a: Arena) {
      a.reset(1);
      for (let k = 0; k < 400 && !a.breaks.length; k++) {
        const v = a.data.qvel, p = a.pose(0), q = a.pose(1), d = Math.hypot(p.x - q.x, p.y - q.y), at = a.model.jnt_dofadr[mj.mj_name2id(a.model, 3, 'b|root')];
        v[at] = 6 * (p.x - q.x) / d; v[at + 1] = 6 * (p.y - q.y) / d;
        a.step(null, null);
      }
    }
    it('breaks parts by hard hits, never the body, and mends on reset', () => {
      const a = tough(), mass = a.mass();
      crash(a);
      expect(a.breaks.length).toBeGreaterThan(0);
      const { side, path } = a.breaks[0];
      expect(path).not.toBe('');
      expect(a.wear(side, path)).toBe(1);
      expect(a.mass(0) + a.mass(1)).toBeLessThan(2 * mass - .1);
      a.reset(1);
      expect(a.breaks).toEqual([]);
      expect(a.wear(side, path)).toBe(0);
      expect(a.mass(0) + a.mass(1)).toBeCloseTo(2 * mass, 9);
    });
    it('breaks nothing when the rule is off', () => {
      const a = pair();
      crash(a);
      expect(a.breaks).toEqual([]);
    });
    it('breaks the same parts at the same moment every time, also in a used arena', () => {
      const run = (a: Arena) => { crash(a); for (let i = 0; i < 50; i++) a.step(null, null); return { breaks: a.breaks, a: { ...a.pose(0) }, b: { ...a.pose(1) } }; };
      const used = tough(), first = run(used);
      expect(first.breaks.length).toBeGreaterThan(0);
      expect(run(used)).toEqual(first);
      expect(run(tough())).toEqual(first);
    });
  });

  describe('body damage', () => {
    const body = (over: Partial<Rules> = {}, id = 'dozer') => { const a = pair(rules({ breakForce: 40, bodyTough: 1, ...over }), id); a.reset(1); return a; };
    /** Wears a body down to a share of what it can take, as hits would. */
    const hurt = (a: Arena, side: 0 | 1, share: number) => { const p = (a as unknown as { pieces: { side: number; path: string; tough: number; hurt: number }[] }).pieces.find(p => p.side === side && !p.path)!; p.hurt = share * p.tough; };
    const strength = (a: Arena) => Array.from(a.model.actuator_forcerange as Float64Array);
    /** b drives into a until it is decided. */
    function ram(a: Arena) {
      for (let k = 0; k < 400 && !a.outcome; k++) {
        const v = a.data.qvel, p = a.pose(0), q = a.pose(1), d = Math.hypot(p.x - q.x, p.y - q.y), at = a.model.jnt_dofadr[mj.mj_name2id(a.model, 3, 'b|root')];
        v[at] = 4 * (p.x - q.x) / d; v[at + 1] = 4 * (p.y - q.y) / d;
        a.step(null, null);
      }
    }
    it('wears by hits until the body is destroyed, and mends on reset', () => {
      const a = body({ bodyTough: .02, ringRadius: 4 });
      ram(a);
      expect(a.outcome).toMatchObject({ reason: 'destroyed' });
      const { winner } = a.outcome!;
      expect([a.wear(0, ''), a.wear(1, '')].map(w => w === 1)).toEqual([winner !== 0, winner !== 1]);
      a.reset(1);
      expect([a.outcome, a.wear(0, ''), a.wear(1, '')]).toEqual([null, 0, 0]);
    });
    it.each([[0, 1], [1, 0]] as const)('robot %i loses with its body', (side, winner) => {
      const a = body();
      hurt(a, side, .99); a.step(null, null);
      expect(a.outcome).toBeNull();
      hurt(a, side, 1); a.step(null, null);
      expect(a.outcome).toMatchObject({ winner, reason: 'destroyed' });
      // The winner takes no more damage, whatever happens to it now.
      const left = a.wear(winner, '');
      ram(a); for (let i = 0; i < 50; i++) a.step(null, null);
      expect(a.wear(winner, '')).toBe(left);
    });
    it('is a draw when both are destroyed at once', () => {
      const a = body();
      hurt(a, 0, 1); hurt(a, 1, 1.5); a.step(null, null);
      expect(a.outcome).toMatchObject({ winner: null, reason: 'destroyed' });
    });
    it('counts before a rival leaving the ring in the same step', () => {
      const a = body();
      hurt(a, 0, 1); place(a, 'b', SIMPLE_RULES.ringRadius + .3, 0); a.step(null, null);
      expect(a.outcome).toMatchObject({ winner: 1, reason: 'destroyed' });
    });
    it('weakens the motors that are left, lets a wreck go limp, and gives all strength back on reset', () => {
      const a = body({ bodyLoss: .3 }), full = strength(a), n = full.length / 2, other = full.slice(n);
      hurt(a, 0, .5); a.step(null, null);
      strength(a).slice(0, n).forEach((f, i) => expect(f).toBeCloseTo(.85 * full[i], 9));
      expect(strength(a).slice(n)).toEqual(other);
      (a as unknown as { snap(p: unknown): void; pieces: { side: number; path: string }[] }).snap((a as unknown as { pieces: { side: number; path: string }[] }).pieces.find(p => p.side === 0 && p.path === 'fl'));
      hurt(a, 0, .8); a.step(null, null);
      const off = a.motors[0].findIndex(m => m.id === 'fl.roll');
      strength(a).slice(0, n).forEach((f, i) => expect(f).toBeCloseTo(i >> 1 === off ? 0 : .76 * full[i], 9));
      hurt(a, 0, 1); a.step(null, null);
      expect(strength(a).slice(0, n).every(f => f === 0)).toBe(true);
      a.reset(1);
      expect(strength(a)).toEqual(full);
    });
    it('tells both brains how worn each body is', () => {
      const a = body(), m = a.motors[0].length, see = (side: 0 | 1) => { const p = new Policy(m, new Float64Array(paramCount(m))); a.observe(side, p); return Array.from(p.obs.slice(BASE_OBS - 2, BASE_OBS)); };
      hurt(a, 0, .25); hurt(a, 1, .5); a.step(null, null);
      expect(see(0)).toEqual([a.wear(0, ''), a.wear(1, '')]);
      expect(see(1)).toEqual([a.wear(1, ''), a.wear(0, '')]);
      expect(a.wear(1, '')).toBeGreaterThanOrEqual(.5);
    });
    it('changes nothing when it is off', () => {
      const run = (over: Partial<Rules>) => { const a = body(over); ram(a); return { a: { ...a.pose(0) }, b: { ...a.pose(1) }, outcome: a.outcome, breaks: a.breaks, wear: a.wear(0, '') }; };
      const off = run({ bodyTough: null });
      expect(off.wear).toBe(0);
      expect({ ...run({ bodyTough: 1e9, bodyLoss: 0 }), wear: 0 }).toEqual(off);
    });
    it('ends the same way every time, also in a used arena', () => {
      const make = () => { const m = new Match(mj, fighter('knocker', 1), fighter('dozer', 2), 4, rules({ breakForce: 40, bodyTough: .1, ringRadius: 4 })); open.push(m); return m; };
      // Real brains, and a push so that they surely meet.
      const run = (m: Match) => {
        m.reset(4);
        for (let k = 0; k < 400 && !m.arena.outcome; k++) {
          const v = m.arena.data.qvel, p = m.arena.pose(0), q = m.arena.pose(1), at = m.arena.model.jnt_dofadr[mj.mj_name2id(m.arena.model, 3, 'b|root')];
          v[at] = 6 * (p.x - q.x); v[at + 1] = 6 * (p.y - q.y);
          m.step();
        }
        for (let i = 0; i < 50; i++) m.step();
        return { outcome: m.arena.outcome, wear: [m.arena.wear(0, ''), m.arena.wear(1, '')], q: Array.from(m.arena.data.qpos as Float64Array) };
      };
      const used = make(), first = run(used);
      expect(first.outcome).toMatchObject({ reason: 'destroyed' });
      expect(run(used)).toEqual(first);
      expect(run(make())).toEqual(first);
    });
  });

  it('gives both sides the same observations in a mirrored state', () => {
    for (const { id } of HOUSE) {
      const a = pair(rules(), id), m = a.motors[0].length;
      for (const seed of [1, 2]) {
        a.reset(seed);
        const pa = new Policy(m, new Float64Array(paramCount(m))), pb = new Policy(m, new Float64Array(paramCount(m)));
        a.observe(0, pa);
        a.observe(1, pb);
        pa.obs.forEach((v, i) => expect(pb.obs[i], `${id}: obs ${i}, seed ${seed}`).toBeCloseTo(v, 6));
      }
    }
  });
});

describe('hammer', () => {
  const swing = (act: number, seconds: number) => {
    const a = new Arena(mj, design('knocker'), { kind: 'none' }), k = a.motors[0].findIndex(m => m.id === 'top.swing');
    a.reset(1, 0);
    const p = new Policy(a.motors[0].length, new Float64Array(newBrain(a.motors[0], 1).theta.length));
    p.step = () => { p.act.fill(0); p.act[k] = act; return p.act; };
    const q = a.model.jnt_qposadr[mj.mj_name2id(a.model, 3, a.motors[0][k].joint)] as number, seen: number[] = [];
    for (let i = 0; i < seconds * 50; i++) { a.step(p, null); seen.push(a.data.qpos[q] * 180 / Math.PI); }
    a.dispose();
    let down = 0, up = true;
    for (const x of seen.slice(25)) { if (up && x < 10) { up = false; down++; } else if (!up && x > 70) up = true; }
    return { down, last: seen.at(-1)! };
  };
  it('keeps striking while its brain wants it to', () => { expect(swing(1, 4).down).toBeGreaterThanOrEqual(5); });
  it('waits, raised, when it does not', () => { const s = swing(-1, 2); expect(s.down).toBe(0); expect(s.last).toBeGreaterThan(80); });
});
