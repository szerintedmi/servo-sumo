import { type Design, designStats, type PartNode, PARTS, type PartType, type Size, type SlotName, validateDesign } from '../core/design.ts';
import { robotXml } from '../core/mjcf.ts';
import { adaptBrain, type Brain, type Net, NET_LIMITS, paramCount } from '../core/policy.ts';
import { RULES } from '../core/rules.ts';
import type { RobotRecord } from './types.ts';

const FORMAT = 'servo-sumo-robot';
export const NAME_MAX = 24;
export const cleanName = (s: string) => s.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, NAME_MAX).trim();
export const copyName = (s: string) => `${cleanName(s).slice(0, NAME_MAX - 5)} copy`;
/** A name as it appears in file names, and as agents may write it. */
export const slug = (s: string) => s.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');

export function exportRobot(r: RobotRecord): string {
  return JSON.stringify({ format: FORMAT, version: 1, name: r.name, design: r.design, brain: r.brain });
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown) => Number.isInteger(v) && (v as number) >= 0;

/** Rebuilds the part tree from known fields only, so nothing unexpected from a file gets stored. */
function cleanPart(v: unknown, depth = 0): PartNode {
  if (!isObj(v) || typeof v.type !== 'string' || !Object.hasOwn(PARTS, v.type)) throw new Error(`It has a part this game does not know${isObj(v) && typeof v.type === 'string' ? `: "${v.type.slice(0, 20)}"` : ''}.`);
  if (typeof v.size !== 'string' || !['s', 'm', 'l'].includes(v.size)) throw new Error('One of its parts has an unknown size.');
  if (depth > 8) throw new Error('Its parts are chained too deep.');
  const n: PartNode = { type: v.type as PartType, size: v.size as Size };
  if (n.type === 'segment') n.axis = v.axis === 'yaw' ? 'yaw' : 'pitch';
  if (v.slots !== undefined) {
    if (!isObj(v.slots)) throw new Error('Its part list is damaged.');
    for (const [s, c] of Object.entries(v.slots)) {
      if (c == null) continue;
      if (!PARTS[n.type].slots.includes(s as SlotName)) throw new Error(`${PARTS[n.type].label} has no "${s.slice(0, 20)}" slot.`);
      (n.slots ??= {})[s as SlotName] = cleanPart(c, depth + 1);
    }
  }
  return n;
}

/** Why a value is not a network shape this game can run, or null if it is. */
export function netProblem(v: unknown): string | null {
  const L = NET_LIMITS, size = (x: unknown, max: number) => count(x) && (x as number) <= max;
  if (!isObj(v) || !Array.isArray(v.hidden) || v.hidden.length > L.layers || !v.hidden.every(u => u !== 0 && size(u, L.units))) return `Its network needs a "hidden" list of at most ${L.layers} layers with 1 to ${L.units} units each.`;
  if (v.activation !== 'tanh' && v.activation !== 'relu') return 'Its network needs "activation": "tanh" or "relu".';
  if (!size(v.memory, L.memory)) return `Its network needs "memory": a whole number from 0 to ${L.memory}.`;
  return null;
}

/** Why a robot with this many motors can't have such a network, or null if it can. */
export function netFault(net: unknown, motors: number): string | null {
  const bad = netProblem(net), n = bad ? 0 : paramCount(motors, net as Net);
  return bad ?? (n > NET_LIMITS.weights ? `That network has ${n} weights, the limit is ${NET_LIMITS.weights}.` : null);
}

/** Why a value is not a usable brain, or null if it is. Checks its own consistency, not whether it fits a body. */
export function brainProblem(v: unknown): string | null {
  if (!isObj(v) || !Array.isArray(v.motors) || !v.motors.every(m => typeof m === 'string') || !Array.isArray(v.theta)) return 'Its training data is damaged.';
  const shape = v.net === undefined ? null : netProblem(v.net);
  if (shape) return shape;
  const need = paramCount(v.motors.length, v.net as Net | undefined);
  if (v.net !== undefined && need > NET_LIMITS.weights) return `Its network has ${need} weights, the limit is ${NET_LIMITS.weights}.`;
  if (v.theta.length !== need) return `Its training data has the wrong length: ${v.theta.length} weights instead of ${need}. It may be from an older version of the game.`;
  if (!v.theta.every(x => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) < 1e4)) return 'Its training data contains invalid numbers.';
  if (!count(v.version) || !count(v.generations)) return 'Its training data is damaged.';
  return null;
}

/** A brain moved onto an edited body. More motors need more weights, so a big network can outgrow the limit: then this throws. */
export function refitBrain(b: Brain, d: Design): Brain {
  const next = adaptBrain(b, robotXml(d, 'a').motors, 1), bad = brainProblem(next);
  if (bad) throw new Error(`Its training can't move to this design. ${bad}${next.net ? ' Use fewer motors.' : ''}`);
  return next;
}

/** Reads an exported robot. Throws an Error with a plain reason. A robot over the limits is accepted: it just can't fight yet. */
export function importRobot(text: string): { name: string; design: Design; brain: Brain | null } {
  let v: unknown;
  try { v = JSON.parse(text); } catch { throw new Error('This file is not a robot file.'); }
  if (!isObj(v) || v.format !== FORMAT) throw new Error('This file is not a robot file.');
  if (v.version !== 1) throw new Error('This robot was made with a newer version of the game.');
  if (!isObj(v.design)) throw new Error('The robot design is missing.');
  const design: Design = { root: cleanPart(v.design.root) };
  const errs = validateDesign(design, { ...RULES, budget: Infinity, maxMotors: 40, maxParts: 40 });
  // A robot without motors or with clashing parts is an unfinished design, which the garage can hold.
  // Counted from the parts: building the robot would fit its parts together, which a design refused for its size must not reach.
  const { motors: count } = designStats(design), bad = errs.filter(e => !/fit together/.test(e) && (count > 0 || !/motor/.test(e)));
  if (bad.length) throw new Error(bad[0]);
  let brain: Brain | null = null;
  if (v.brain != null) {
    const p = brainProblem(v.brain);
    if (p) throw new Error(p);
    const b = v.brain as unknown as Brain, motors = robotXml(design, 'a').motors.map(m => m.id);
    if (b.motors.length !== motors.length || b.motors.some((m, i) => m !== motors[i])) throw new Error('Its training does not match its motors.');
    brain = { motors: [...b.motors], theta: [...b.theta], version: b.version, generations: b.generations, ...(b.net && { net: { hidden: [...b.net.hidden], activation: b.net.activation, memory: b.net.memory } }) };
  }
  return { name: (typeof v.name === 'string' && cleanName(v.name)) || 'Imported robot', design, brain };
}
