import { type Rules, RULES } from './rules.ts';

export type Size = 's' | 'm' | 'l';
export type PartType = 'core' | 'segment' | 'wheel' | 'leg' | 'flipper' | 'spinner' | 'wedge' | 'plate' | 'weight' | 'skid';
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
  motors: number;
  slots: SlotName[];
  /** Slots this part may be bolted to; undefined means any. */
  fits?: SlotName[];
}

const cost = (s: number, m: number, l: number) => ({ s, m, l });

export const PARTS: Record<PartType, PartInfo> = {
  core: { label: 'Core', blurb: 'Brain and battery. If it leaves the ring, you lose.', cost: cost(10, 16, 24), motors: 0, slots: ['front', 'back', 'top', 'fl', 'fr', 'bl', 'br'] },
  segment: { label: 'Spine segment', blurb: 'Body block on a servo joint. Grippy belly. Chain them for snakes and long bodies.', cost: cost(8, 11, 15), motors: 1, slots: ['front', 'left', 'right', 'top'] },
  wheel: { label: 'Wheel', blurb: 'Motorised. Small sits low but slips, large is fast and grippy.', cost: cost(12, 15, 19), motors: 1, slots: [], fits: ['fl', 'fr', 'bl', 'br', 'left', 'right'] },
  leg: { label: 'Leg', blurb: 'Two servos: swing and lift. Grips better than any wheel.', cost: cost(8, 11, 14), motors: 2, slots: [], fits: ['fl', 'fr', 'bl', 'br', 'left', 'right', 'front', 'back'] },
  flipper: { label: 'Flipper', blurb: 'Strong servo paddle that swings up and down.', cost: cost(12, 16, 20), motors: 1, slots: [] },
  spinner: { label: 'Spinner', blurb: 'Spinning bar. Knocks things sideways, including you.', cost: cost(12, 17, 22), motors: 1, slots: [] },
  wedge: { label: 'Wedge', blurb: 'Hinged ramp that drops to the floor and gets under opponents.', cost: cost(8, 12, 16), motors: 0, slots: [], fits: ['front', 'back', 'left', 'right'] },
  plate: { label: 'Plate', blurb: 'Fixed bumper.', cost: cost(4, 6, 8), motors: 0, slots: [], fits: ['front', 'back', 'left', 'right'] },
  weight: { label: 'Weight', blurb: 'Steel block. Harder to push, slower to move.', cost: cost(4, 7, 11), motors: 0, slots: [] },
  skid: { label: 'Skid', blurb: 'Slippery ball that holds a corner up.', cost: cost(2, 2, 3), motors: 0, slots: [], fits: ['fl', 'fr', 'bl', 'br', 'left', 'right', 'front', 'back'] },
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

export function canFit(type: PartType, slot: SlotName): boolean {
  const f = PARTS[type].fits;
  return type !== 'core' && (!f || f.includes(slot));
}

export function designStats(d: Design): { cost: number; motors: number; parts: number } {
  let c = 0, motors = 0, parts = 0;
  walk(d, n => { c += PARTS[n.type].cost[n.size]; motors += PARTS[n.type].motors; parts++; });
  return { cost: c, motors, parts };
}

/** Human-readable reasons a design is illegal; empty means legal. Mass is checked by `robotMass` once physics is loaded. */
export function validateDesign(d: Design, rules: Rules = RULES): string[] {
  const errs: string[] = [];
  const check = (n: PartNode, slot: SlotName | null, depth: number) => {
    // hasOwn: imported JSON may name inherited properties such as "constructor".
    const info = Object.hasOwn(PARTS, n?.type) ? PARTS[n.type] : null;
    if (!info) { errs.push(`Unknown part "${String(n?.type)}".`); return; }
    if (!Object.hasOwn(info.cost, n.size)) errs.push(`${info.label} has an unknown size.`);
    if (slot === null ? n.type !== 'core' : !canFit(n.type, slot)) errs.push(`${info.label} can't go in the ${slot ?? 'root'} slot.`);
    if (depth > 8) { errs.push('Parts are chained too deep.'); return; }
    for (const [s, c] of Object.entries(n.slots ?? {})) {
      if (!info.slots.includes(s as SlotName)) errs.push(`${info.label} has no ${s} slot.`);
      else if (c) check(c, s as SlotName, depth + 1);
    }
  };
  check(d?.root, null, 0);
  if (errs.length) return errs;
  const s = designStats(d);
  if (s.cost > rules.budget) errs.push(`Costs ${s.cost} points, the budget is ${rules.budget}.`);
  if (s.motors > rules.maxMotors) errs.push(`Has ${s.motors} motors, the limit is ${rules.maxMotors}.`);
  if (s.parts > rules.maxParts) errs.push(`Has ${s.parts} parts, the limit is ${rules.maxParts}.`);
  if (s.motors === 0) errs.push('Needs at least one motor.');
  return errs;
}
