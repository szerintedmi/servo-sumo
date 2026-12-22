import { beforeAll, describe, expect, it } from 'vitest';
import { Arena } from '../src/core/arena.ts';
import { type Design, mirrorPath, type PartNode, PARTS, type PartType, setNode, type Size, type SlotName, validateDesign, walk } from '../src/core/design.ts';
import { fit, MAX_BRACKET } from '../src/core/fit.ts';
import { HOUSE } from '../src/core/house.ts';
import { loadPhysics, type Mujoco } from '../src/core/physics.ts';
import { Rng } from '../src/core/rng.ts';
import { RULES } from '../src/core/rules.ts';

const FREE = { ...RULES, budget: Infinity, maxMotors: 99, maxParts: 99 };
const core = (size: Size, slots: PartNode['slots']): Design => ({ root: { type: 'core', size, slots } });
const p = (type: PartType, size: Size): PartNode => ({ type, size });

/** Random mirrored robots with parts in any slot. */
function builds(count: number, seed: number): Design[] {
  const rng = new Rng(seed), types = (Object.keys(PARTS) as PartType[]).filter(t => t !== 'core'), sizes: Size[] = ['s', 'm', 'l'];
  return Array.from({ length: count }, () => {
    let d = core(sizes[rng.int(3)], { back: p('leg', 's') });
    for (let k = 0; k < 7; k++) {
      const free: string[] = [];
      walk(d, (n, path) => { for (const s of PARTS[n.type].slots) if (!n.slots?.[s]) free.push(path ? `${path}.${s}` : s); });
      if (!free.length) break;
      const path = free[rng.int(free.length)], n = p(types[rng.int(types.length)], sizes[rng.int(3)]), twin = mirrorPath(path);
      d = setNode(d, path, n);
      if (twin) d = setNode(d, twin, n);
    }
    return d;
  });
}

let mj: Mujoco;
beforeAll(async () => { mj = await loadPhysics(); });

/** The deepest overlap in metres by the physics engine's own measure, turning wheels and spinners through a full circle. */
function deepest(d: Design): number {
  const a = new Arena(mj, d, { kind: 'none' }), m = a.model, buf = new mj.DoubleBuffer(6);
  a.reset(1);
  const names = Array.from({ length: m.ngeom }, (_, g) => a.geomName(g).split('|')), mine = names.flatMap((n, g) => (n[0] === 'a' && n[2] !== 'bracket' ? [g] : []));
  const up = (s: string) => s.slice(0, Math.max(0, s.lastIndexOf('.'))), start = Float64Array.from(a.data.qpos);
  const turning = a.motors[0].filter(x => x.kind === 'spin').map(x => m.jnt_qposadr[mj.mj_name2id(m, 3, x.joint)] as number);
  let worst = 0;
  for (let s = 0; s < (turning.length ? 6 : 1); s++) {
    a.data.qpos.set(start);
    for (const q of turning) a.data.qpos[q] = s * Math.PI / 6;
    mj.mj_kinematics(m, a.data);
    for (const i of mine) for (const j of mine) {
      const x = names[i][1], y = names[j][1];
      if (i >= j || x === y || x && up(x) === y || y && up(y) === x) continue;
      worst = Math.max(worst, -mj.mj_geomDistance(m, a.data, i, j, .01, buf));
    }
  }
  buf.delete(); a.dispose();
  return worst;
}

describe('fit', () => {
  it('leaves no overlap the physics engine can find', () => {
    let moved = 0;
    for (const d of [...HOUSE.map(h => h.design), ...builds(500, 3)]) {
      const { out, clash } = fit(d);
      if (clash) continue;
      if (out.size) moved++;
      expect(deepest(d), JSON.stringify(d)).toBeLessThan(.0045);
    }
    expect(moved).toBeGreaterThan(20);
  });

  it('moves both sides alike, and never further than a bracket reaches', () => {
    for (const d of builds(100, 8)) for (const [path, v] of fit(d).out) {
      expect(v).toBeLessThanOrEqual(MAX_BRACKET + 1e-9);
      const twin = mirrorPath(path);
      if (twin) expect(fit(d).out.get(twin)).toBe(v);
    }
  });

  it('uses no brackets when nothing clashes', () => {
    expect(fit(core('m', { fl: p('wheel', 's'), fr: p('wheel', 's'), front: p('wedge', 's') })).out.size).toBe(0);
  });

  it('names the parts that cannot be made to fit', () => {
    const bad = builds(400, 5).find(d => fit(d).clash);
    expect(bad && validateDesign(bad, FREE).join(' ')).toMatch(/\) and .*don't fit together/);
  });

  it('rolls forwards on wheels in any slot', () => {
    for (const slot of ['front', 'back', 'left', 'fl'] as SlotName[]) {
      const twin = mirrorPath(slot) as SlotName | null, a = new Arena(mj, core('m', { [slot]: p('wheel', 'l'), ...(twin && { [twin]: p('wheel', 'l') }) }), { kind: 'none' });
      a.reset(1, 0);
      const s = a.pose(0), r = a.data.xmat, b = mj.mj_name2id(a.model, 1, 'a'), fx = r[9 * b], fy = r[9 * b + 3];
      a.data.ctrl.fill(8);
      for (let i = 0; i < 300; i++) mj.mj_step(a.model, a.data);
      a.step(null, null);
      const e = a.pose(0);
      expect((e.x - s.x) * fx + (e.y - s.y) * fy, slot).toBeGreaterThan(.02);
      a.dispose();
    }
  });
});

it('refuses a huge design without trying to fit it', () => {
  const grow = (depth: number): PartNode => ({ ...p('frame', 'l'), ...(depth && { slots: { front: grow(depth - 1), left: grow(depth - 1), right: grow(depth - 1), top: grow(depth - 1) } }) });
  const huge = core('l', { front: grow(5), back: grow(5) }), start = performance.now();
  expect(validateDesign(huge).join()).toMatch(/Has 2731 parts/);
  expect(performance.now() - start).toBeLessThan(500);
});
