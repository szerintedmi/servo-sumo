import { type Design, mirrorPath, type PartNode, PARTS, type Size, type SlotName } from './design.ts';
import { Math } from './math.ts';

/**
 * Where parts sit, and how they make room for each other. A robot's own parts never collide in the physics, so this is
 * what keeps them from sharing space: a part that would clash moves outward on a bracket until it is clear.
 */
const I: Record<Size, number> = { s: 0, m: 1, l: 2 };
export const pick = (n: PartNode, v: readonly [number, number, number]) => v[I[n.size]];
type V3 = [number, number, number];

/** Part measurements in metres, shared by the physics and the fitting. */
export const DIM = {
  wheel: { r: [.04, .055, .072], half: .016, gap: .006, drop: -.012 },
  leg: { long: [.07, .09, .115], out: .7, hip: .014, foot: .018, toe: .012, raise: .016 },
  flipper: { long: [.05, .065, .085], wide: [.04, .055, .07], thick: .006, gap: .008, raise: .012 },
  hammer: { long: [.09, .115, .145], r: [.016, .02, .025], tall: 1.5, handle: .008, gap: .008, clear: .003 },
  fist: { wide: [.022, .028, .036], deep: .8, gap: .004 },
  spinner: { long: [.07, .09, .11], wide: .012, thick: .01, gap: .01, raise: .02 },
  wedge: { long: [.035, .045, .055], wide: [.05, .065, .08], thick: .003, raise: .006 },
  armour: { wide: [.05, .07, .095], thick: [.008, .01, .012], tall: [.026, .034, .042], top: .8 },
  skid: { r: [.012, .015, .018], low: [-.028, -.04, -.055], inset: .002 },
} as const satisfies Record<string, Record<string, number | readonly [number, number, number]>>;
const SEG_GAP = .015;

/** Half-extents of the block-like parts that carry slots. */
export function blockHalf(n: PartNode): V3 {
  return n.type === 'core' ? [pick(n, [.08, .11, .14]), pick(n, [.06, .08, .1]), pick(n, [.025, .03, .035])]
    : n.type === 'frame' ? [pick(n, [.035, .045, .06]), pick(n, [.035, .045, .055]), pick(n, [.015, .018, .022])]
    : [pick(n, [.04, .055, .075]), pick(n, [.04, .05, .06]), pick(n, [.02, .025, .03])];
}
/** The middle of a block, seen from the slot it is bolted to. A frame on top stands on its parent instead of sticking out. */
export function blockAt(n: PartNode, on: SlotName | null): [number, number] {
  const [x, , z] = blockHalf(n);
  return n.type === 'core' ? [0, 0] : n.type === 'frame' ? (on === 'top' ? [0, z] : [x, 0]) : [x + SEG_GAP, 0];
}
/** Where a slot sits on its block, and which way it faces (yaw in degrees; children build along their local +x). `on`: the slot the block itself is bolted to. */
export function slotPose(n: PartNode, s: SlotName, on: SlotName | null): { pos: V3; yaw: number } {
  const [x, y, z] = blockHalf(n), [ox, oz] = blockAt(n, on);
  switch (s) {
    case 'front': return { pos: [ox + x, 0, oz], yaw: 0 };
    case 'back': return { pos: [ox - x, 0, oz], yaw: 180 };
    case 'top': return { pos: [ox, 0, oz + z], yaw: 0 };
    case 'fl': return { pos: [ox + x * .82, y, oz], yaw: 90 };
    case 'fr': return { pos: [ox + x * .82, -y, oz], yaw: -90 };
    case 'bl': return { pos: [ox - x * .82, y, oz], yaw: 90 };
    case 'br': return { pos: [ox - x * .82, -y, oz], yaw: -90 };
    case 'left': return { pos: [ox, y, oz], yaw: 90 };
    case 'right': return { pos: [ox, -y, oz], yaw: -90 };
  }
}
/** Where a part goes: its slot, plus its bracket. A hammer on top stands at the front edge, so it reaches what is ahead. */
export function mount(n: PartNode, s: SlotName, on: SlotName | null, out: number): { pos: V3; yaw: number } {
  const { pos: [x0, y, z], yaw } = slotPose(n, s, on), a = yaw * Math.PI / 180, x = x0 + (s === 'top' && n.slots?.top?.type === 'hammer' ? blockHalf(n)[0] - .015 : 0);
  return { yaw, pos: s === 'top' ? [x, y, z + out] : [x + out * Math.round(Math.cos(a)), y + out * Math.round(Math.sin(a)), z] };
}

/** Wheels always roll forwards: which way the robot's left is, seen from a slot that faces `yaw`. */
export function axle(yaw: number): [number, number] {
  const a = yaw * Math.PI / 180;
  return [Math.round(Math.sin(a)) || 0, Math.round(Math.cos(a)) || 0];
}
/** The middle of a wheel, seen from its slot. */
export function wheelAt(n: PartNode, slot: SlotName, yaw: number): V3 {
  const { r, half, gap, drop } = DIM.wheel, R = pick(n, r);
  return slot === 'top' ? [0, 0, R + gap] : [(axle(yaw)[0] ? half : R) + gap, 0, drop];
}
export const hammerRaise = (n: PartNode) => DIM.hammer.tall * pick(n, DIM.hammer.r) + DIM.hammer.clear;

/** A box, or a disc: anything that turns full circles takes up all the room it sweeps. */
type Solid = { c: V3; h: V3 } & ({ r?: undefined } | { r: number; axis: 0 | 1 | 2 });
const box = (c: V3, h: V3): Solid => ({ c, h });
const disc = (c: V3, axis: 0 | 1 | 2, r: number, half: number): Solid => { const h: V3 = [r, r, r]; h[axis] = half; return { c, h, r, axis }; };

/** The room a part takes at rest, seen from its slot. */
function solids(n: PartNode, slot: SlotName | null, yaw: number): Solid[] {
  const top = slot === 'top';
  switch (n.type) {
    case 'core': case 'frame': case 'segment': { const [x, z] = blockAt(n, slot); return [box([x, 0, z], blockHalf(n))]; }
    case 'wheel': return [disc(wheelAt(n, slot!, yaw), axle(yaw)[0] ? 0 : 1, pick(n, DIM.wheel.r), DIM.wheel.half)];
    case 'leg': {
      const D = DIM.leg, L = pick(n, D.long), out = L * D.out, z = top ? D.raise : 0, reach = L + D.foot;
      return [box([out / 2, 0, z], [out / 2 + D.hip, D.hip, D.hip]), box([out + D.toe, 0, z + (top ? 1 : -1) * reach / 2], [D.foot, D.foot, reach / 2])];
    }
    case 'flipper': { const D = DIM.flipper, L = pick(n, D.long); return [box(top ? [L, 0, D.raise] : [D.gap + L, 0, 0], [L, pick(n, D.wide), D.thick])]; }
    case 'hammer': {
      const D = DIM.hammer, L = pick(n, D.long), r = pick(n, D.r), x = top ? 0 : D.gap, z = top ? hammerRaise(n) : 0;
      return [box([x + L / 2, 0, z], [L / 2 + D.handle, D.handle, D.handle]), disc([x + L, 0, z], 2, r, r * D.tall)];
    }
    case 'fist': { const D = DIM.fist, w = pick(n, D.wide); return [box([w + D.gap, 0, top ? w : 0], [w * D.deep, w, w * D.deep])]; }
    case 'spinner': { const D = DIM.spinner, L = pick(n, D.long); return [disc(top ? [0, 0, D.raise] : [L + D.gap, 0, 0], 2, Math.hypot(L, D.wide), D.thick)]; }
    case 'wedge': { const D = DIM.wedge, L = pick(n, D.long); return [box([L, 0, top ? D.raise : 0], [L, pick(n, D.wide), D.thick])]; }
    case 'armour': { const D = DIM.armour, w = pick(n, D.wide), t = pick(n, D.thick); return [top ? box([0, 0, t], [w, w * D.top, t]) : box([t, 0, 0], [t, w, pick(n, D.tall)])]; }
    case 'skid': { const D = DIM.skid, r = pick(n, D.r), z = pick(n, D.low); return [box([top ? 0 : -r - D.inset, 0, top ? -z / 2 : z / 2], [r, r, -z / 2 + r])]; }
  }
}

/** Contact this shallow does not show. */
const TOUCH = .003;
/** How deep two solids overlap, 0 if they are clear of each other. */
function depth(a: Solid, b: Solid): number {
  let d = Infinity;
  for (let i = 0; i < 3; i++) { d = Math.min(d, a.h[i] + b.h[i] - Math.abs(a.c[i] - b.c[i])); if (d <= TOUCH) return 0; }
  for (const [p, q] of [[a, b], [b, a]]) {
    if (p.r === undefined) continue;
    const [i, j] = [0, 1, 2].filter(k => k !== p.axis), x = Math.abs(p.c[i] - q.c[i]), y = Math.abs(p.c[j] - q.c[j]);
    const gap = q.r !== undefined && q.axis === p.axis ? Math.hypot(x, y) - q.r : Math.hypot(Math.max(0, x - q.h[i]), Math.max(0, y - q.h[j]));
    d = Math.min(d, p.r - gap);
  }
  return d <= TOUCH ? 0 : d;
}

/** Longest bracket, and how finely it is adjusted. */
export const MAX_BRACKET = .07;
const STEP = .004;
interface Placed { path: string; solids: Solid[] }
export interface Fit { /** Bracket length in metres for each part that had to move. */ out: Map<string, number>; /** Two parts that still clash. */ clash: [string, string] | null }

const parent = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf('.')));
function place(d: Design, out: Map<string, number>): Placed[] {
  const all: Placed[] = [];
  const go = (n: PartNode, path: string, slot: SlotName | null, at: V3, yaw: number) => {
    const [s, c] = axle(yaw), turn = ([x, y, z]: V3): V3 => [at[0] + c * x - s * y, at[1] + s * x + c * y, at[2] + z];
    all.push({ path, solids: solids(n, slot, yaw).map(o => {
      const h: V3 = s ? [o.h[1], o.h[0], o.h[2]] : o.h, m = { c: turn(o.c), h };
      return o.r === undefined ? m : { ...m, r: o.r, axis: s && o.axis !== 2 ? (1 - o.axis) as 0 | 1 : o.axis };
    }) });
    for (const k of PARTS[n.type].slots) {
      const child = n.slots?.[k], p = path ? `${path}.${k}` : k;
      if (!child) continue;
      const m = mount(n, k, slot, out.get(p) ?? 0);
      go(child, p, k, turn(m.pos), yaw + m.yaw);
    }
  };
  go(d.root, '', null, [0, 0, 0], 0);
  return all;
}
/** Total overlap, and the worst pair. A part may touch the one that carries it. */
function overlap(all: Placed[]): { sum: number; pair: [string, string] | null } {
  let sum = 0, most = 0, pair: [string, string] | null = null;
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    const a = all[i], b = all[j];
    if (b.path && parent(b.path) === a.path || a.path && parent(a.path) === b.path) continue;
    for (const p of a.solids) for (const q of b.solids) { const x = depth(p, q); sum += x; if (x > most + 1e-9) { most = x; pair = [a.path, b.path]; } }
  }
  return { sum, pair };
}

const known = new Map<string, Fit>();
/** Finds short brackets that keep a robot's parts apart. The same design always gives the same answer, and mirrored designs stay mirrored. */
export function fit(d: Design): Fit {
  const key = JSON.stringify(d.root), old = known.get(key);
  if (old) return old;
  const out = new Map<string, number>(), paths = new Set(place(d, out).map(p => p.path));
  const push = (p: string, v: number) => { for (const q of [p, mirrorPath(p)]) if (q !== null && paths.has(q)) { if (v) out.set(q, v); else out.delete(q); } };
  let now = overlap(place(d, out));
  for (let turn = 0; now.pair && turn < 25; turn++) {
    let best: { path: string; v: number; cost: number } | null = null;
    const movable = new Set<string>();
    for (let p of now.pair) for (; p; p = parent(p)) movable.add(p);
    for (const path of movable) {
      const had = out.get(path) ?? 0;
      for (let v = had + STEP; v <= MAX_BRACKET + 1e-9; v += STEP) {
        push(path, v);
        const { sum } = overlap(place(d, out)), cost = sum * 3 + v - had;
        if (!best || cost < best.cost - 1e-9) best = { path, v, cost };
        if (!sum) break;
      }
      push(path, had);
    }
    if (!best) break;
    push(best.path, best.v);
    now = overlap(place(d, out));
  }
  const answer = { out, clash: now.pair };
  if (known.size > 300) known.clear();
  known.set(key, answer);
  return answer;
}
