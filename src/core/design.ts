import { fit } from './fit.ts';
import { type Rules, RULES } from './rules.ts';

export type Size = 's' | 'm' | 'l';
export type PartType = 'core' | 'segment' | 'wheel' | 'leg' | 'flipper' | 'hammer' | 'fist' | 'spinner' | 'wedge' | 'armour' | 'frame' | 'skid';
export type SlotName = 'front' | 'back' | 'top' | 'fl' | 'fr' | 'bl' | 'br' | 'left' | 'right';

/** One part and whatever is bolted to its slots. Plain JSON, so a design can be stored, exported or sent to a server. */
export interface PartNode {
  type: PartType;
  size: Size;
  /** `segment` only: whether its servo bends up/down or left/right. */
  axis?: 'pitch' | 'yaw';
  slots?: Partial<Record<SlotName, PartNode>>;
}
export interface Design { root: PartNode }

export interface PartInfo {
  label: string;
  blurb: string;
  cost: Record<Size, number>;
  /** How much hard hitting it survives, in newton-seconds above the rules' `breakForce`. The core is the body: once worn down, the robot is destroyed. */
  tough: Record<Size, number>;
  /** Weapons only: how many times more damage its hits do. */
  hit?: number;
  motors: number;
  slots: SlotName[];
}

const by = (s: number, m: number, l: number) => ({ s, m, l });

export const PARTS: Record<PartType, PartInfo> = {
  core: { label: 'Core', blurb: 'Brain and battery. If it leaves the ring or is wrecked, you lose.', cost: by(10, 16, 24), tough: by(50, 60, 70), motors: 0, slots: ['front', 'back', 'top', 'fl', 'fr', 'left', 'right', 'bl', 'br'] },
  frame: { label: 'Frame', blurb: 'Cheap block with four more slots. Lose it and you lose all it carries.', cost: by(4, 6, 8), tough: by(4, 6, 8), motors: 0, slots: ['front', 'left', 'right', 'top'] },
  segment: { label: 'Spine segment', blurb: 'Block on a bending joint, with a grippy belly. Chain them for snakes and long bodies.', cost: by(8, 11, 15), tough: by(16, 24, 32), motors: 1, slots: ['front', 'left', 'right', 'top'] },
  wheel: { label: 'Wheel', blurb: 'Fast. Small sits low, large is quicker and grips a little better.', cost: by(12, 15, 19), tough: by(12, 16, 20), motors: 1, slots: [] },
  leg: { label: 'Leg', blurb: 'Grips better than any wheel, but is slow and snaps more easily.', cost: by(7, 10, 13), tough: by(10, 14, 18), motors: 2, slots: [] },
  skid: { label: 'Skid', blurb: 'Slippery peg under the edge that holds it up.', cost: by(2, 2, 3), tough: by(2, 3, 4), motors: 0, slots: [] },
  wedge: { label: 'Wedge', blurb: 'Hinged ramp that slides under wheels. Legs step over it.', cost: by(9, 13, 17), tough: by(2, 3, 4), motors: 0, slots: [] },
  flipper: { label: 'Flipper', blurb: 'Strong paddle. Throws whatever is on top of it.', cost: by(10, 14, 18), tough: by(3, 4, 5), motors: 1, slots: [] },
  hammer: { label: 'Hammer', blurb: 'Heavy head on a swinging arm. Breaks parts, makes you top-heavy.', cost: by(12, 16, 20), tough: by(6, 8, 10), hit: 15, motors: 1, slots: [] },
  fist: { label: 'Fist', blurb: 'Punches straight out. Shoves the rival away, and you too.', cost: by(12, 16, 20), tough: by(6, 8, 10), hit: 12, motors: 1, slots: [] },
  spinner: { label: 'Spinner', blurb: 'Fast steel bar. Breaks parts, and throws you around as well.', cost: by(12, 17, 22), tough: by(6, 8, 10), hit: 9, motors: 1, slots: [] },
  armour: { label: 'Armour', blurb: 'Thick steel. Heavy and very hard to break.', cost: by(5, 8, 12), tough: by(16, 24, 32), motors: 0, slots: [] },
};

/** Visits every part, parents first. Paths look like '', 'front', 'front.left' and are stable across edits elsewhere. */
export function walk(d: Design, fn: (n: PartNode, path: string, slot: SlotName | null) => void): void {
  const go = (n: PartNode, path: string, slot: SlotName | null) => {
    fn(n, path, slot);
    for (const s of PARTS[n.type].slots) {
      const c = n.slots?.[s];
      if (c) go(c, path ? `${path}.${s}` : s, s);
    }
  };
  go(d.root, '', null);
}

export function getNode(d: Design, path: string): PartNode | undefined {
  let n: PartNode | undefined = d.root;
  if (path) for (const s of path.split('.')) n = n?.slots?.[s as SlotName];
  return n;
}

/** Returns a copy of the design with `node` at `path` (or that slot emptied when `node` is null). */
export function setNode(d: Design, path: string, node: PartNode | null): Design {
  const copy = structuredClone(d);
  if (!path) { if (node) copy.root = node; return copy; }
  const keys = path.split('.') as SlotName[], last = keys.pop()!;
  const parent = getNode(copy, keys.join('.'));
  if (!parent) throw new Error(`no part at ${path}`);
  parent.slots ??= {};
  if (node) parent.slots[last] = node; else delete parent.slots[last];
  return copy;
}

const MIRROR: Partial<Record<SlotName, SlotName>> = { fl: 'fr', fr: 'fl', bl: 'br', br: 'bl', left: 'right', right: 'left' };
/** The left/right mirror image of a path, or null if it lies on the centre line. */
export function mirrorPath(path: string): string | null {
  const m = path.split('.').map(s => MIRROR[s as SlotName] ?? s).join('.');
  return m === path ? null : m;
}

export function designStats(d: Design): { cost: number; motors: number; parts: number } {
  let c = 0, motors = 0, parts = 0;
  walk(d, n => { c += PARTS[n.type].cost[n.size]; motors += PARTS[n.type].motors; parts++; });
  return { cost: c, motors, parts };
}

const PLACE: Record<SlotName, string> = { front: 'front', back: 'back', top: 'top', fl: 'front left', fr: 'front right', bl: 'back left', br: 'back right', left: 'left', right: 'right' };
const partName = (d: Design, path: string) => PARTS[getNode(d, path)!.type].label + (path ? ` (${path.split('.').map(s => PLACE[s as SlotName]).join(', ')})` : '');

/** Whether a path leads to a slot that exists on the part there. The slot itself may be empty. */
export function hasSlot(d: Design, path: string): boolean {
  const keys = path.split('.'), slot = keys.pop() as SlotName, parent = getNode(d, keys.join('.'));
  return !!parent && PARTS[parent.type].slots.includes(slot);
}

const MAX_DEPTH = 8;
/** What is wrong with the part tree itself, such as parts this version of the game doesn't know. Too long a chain can be repaired in the workshop; pass Infinity to leave it out. */
export function structureErrors(d: Design, maxDepth = MAX_DEPTH): string[] {
  const errs: string[] = [];
  const check = (n: PartNode, slot: SlotName | null, depth: number) => {
    // hasOwn: imported JSON may name inherited properties such as "constructor".
    const info = Object.hasOwn(PARTS, n?.type) ? PARTS[n.type] : null;
    if (!info) { errs.push(`Unknown part "${String(n?.type)}".`); return; }
    if (!Object.hasOwn(info.cost, n.size)) errs.push(`${info.label} has an unknown size.`);
    if (slot === null ? n.type !== 'core' : n.type === 'core') errs.push(`${info.label} can't go in the ${slot ?? 'root'} slot.`);
    if (depth > maxDepth) { errs.push('Parts are chained too deep.'); return; }
    for (const [s, c] of Object.entries(n.slots ?? {})) {
      if (!info.slots.includes(s as SlotName)) errs.push(`${info.label} has no ${s} slot.`);
      else if (c) check(c, s as SlotName, depth + 1);
    }
  };
  check(d?.root, null, 0);
  return errs;
}

/** Human-readable reasons a design is illegal; empty means legal. Mass is checked by `robotMass` once physics is loaded. */
export function validateDesign(d: Design, rules: Rules = RULES): string[] {
  const errs = structureErrors(d);
  if (errs.length) return errs;
  const s = designStats(d);
  if (s.cost > rules.budget) errs.push(`Costs ${s.cost} points, the budget is ${rules.budget}.`);
  if (s.motors > rules.maxMotors) errs.push(`Has ${s.motors} motors, the limit is ${rules.maxMotors}.`);
  if (s.parts > rules.maxParts) errs.push(`Has ${s.parts} parts, the limit is ${rules.maxParts}.`);
  if (s.motors === 0) errs.push('Needs at least one motor.');
  // Fitting compares every pair of parts many times over, so a huge upload must not get that far.
  if (s.parts > rules.maxParts) return errs;
  const { clash } = fit(d);
  if (clash) errs.push(`${clash.map(p => partName(d, p)).join(' and ')} don't fit together. Try a smaller size or another place.`);
  return errs;
}
