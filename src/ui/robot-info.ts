import { Arena } from '../core/arena.ts';
import { trained } from '../core/brains.ts';
import { type Design, type PartNode, PARTS, type PartType, type Size, type SlotName, structureErrors, validateDesign } from '../core/design.ts';
import { HOUSE } from '../core/house.ts';
import type { Fighter } from '../core/match.ts';
import { robotXml } from '../core/mjcf.ts';
import type { Mujoco } from '../core/physics.ts';
import { adaptBrain, type Brain, newBrain } from '../core/policy.ts';
import { RULES } from '../core/rules.ts';
import type { IconName } from './icons.ts';
import type { MatchRecord, MatchSide, RobotRecord } from '../store/index.ts';

export const SIZE_NAME: Record<Size, string> = { s: 'Small', m: 'Medium', l: 'Large' };
const SLOT: Record<SlotName, string> = { front: 'Front', back: 'Back', top: 'Top', fl: 'Front left', fr: 'Front right', bl: 'Back left', br: 'Back right', left: 'Left', right: 'Right' };
/** The front of a segment or frame is its far end, wherever that points. A frame on top does face forward. `on`: the slot the parent sits in. */
export const slotName = (s: SlotName, parent: PartNode, on: SlotName | null) => (s === 'front' && parent.type !== 'core' && !(parent.type === 'frame' && on === 'top') ? 'End' : SLOT[s]);
/** How well a part stands up to hard hits, in plain words. */
export function toughness(type: PartType, size: Size): string {
  const t = PARTS[type].tough[size];
  return t < 4 ? 'breaks easily' : t < 16 ? 'sturdy' : 'very tough';
}

/** Nobori banner colours. A robot keeps the same one everywhere. */
export const PAINT = ['#cf3a29', '#2f5fb3', '#247a56', '#7d479b', '#b4600c', '#bb3a74'];
/** What decides the colour of a leaderboard entry: the player's own keep the one they have in the garage. */
export const paintKey = (r: { id: string; source?: string | null }) => r.source ?? r.id;
export function paintOf(id: string): number {
  const h = HOUSE.findIndex(x => x.id === id);
  if (h >= 0) return (h * 5 + 1) % PAINT.length;
  let x = 7; for (const c of id) x = (x * 31 + c.charCodeAt(0)) >>> 0;
  return x % PAINT.length;
}
/** Two different colours for two robots in one ring. */
export function paintPair(a: string, b: string): [string, string] {
  const i = paintOf(a), j = paintOf(b);
  return [PAINT[i], PAINT[i === j ? (j + 1) % PAINT.length : j]];
}

const masses = new Map<string, number>();
function massOf(mj: Mujoco, d: Design): number {
  const key = JSON.stringify(d);
  let m = masses.get(key);
  if (m === undefined) {
    const a = new Arena(mj, d, { kind: 'none' });
    m = a.mass(); a.dispose(); masses.set(key, m);
  }
  return m;
}
export const kg = (m: number) => `${m.toFixed(2)} kg`;
export function massProblem(m: number): string | null { return m > RULES.maxMass ? `Weighs ${kg(m)}, the limit is ${kg(RULES.maxMass)}.` : null; }
/** Every reason a robot may not fight or train. Empty means it's legal. */
export function problems(mj: Mujoco, d: Design): string[] {
  // Weighing builds the robot, which only works with parts this version knows.
  const unknown = structureErrors(d);
  if (unknown.length) return unknown;
  const errs = validateDesign(d), heavy = massProblem(massOf(mj, d));
  return heavy ? [...errs, heavy] : errs;
}

export const motorsOf = (d: Design) => robotXml(d, 'a').motors;
export function fittedBrain(d: Design, b: Brain | null): Brain { return b ? adaptBrain(b, motorsOf(d), 1) : newBrain(motorsOf(d), 1); }
export const fighter = (r: Pick<RobotRecord, 'design' | 'brain'>): Fighter => ({ design: r.design, brain: fittedBrain(r.design, r.brain) });

export const elo = (n: number) => String(Math.round(n));
export const rating = (r: { elo: number; margin: number }) => `${elo(r.elo)} ±${Math.round(r.margin)}`;
export const record = (r: { wins: number; losses: number; draws: number }) => `${r.wins} won, ${r.losses} lost, ${r.draws} drawn`;
export const eloChange = (s: MatchSide) => { const d = Math.round(s.eloAfter) - Math.round(s.eloBefore); return `${d >= 0 ? '+' : '−'}${Math.abs(d)}`; };
export const newSeed = () => crypto.getRandomValues(new Uint32Array(1))[0] >>> 1;

export function resultText(m: Pick<MatchRecord, 'winner' | 'reason' | 'time'>, names: [string, string]): string {
  const t = `${m.time.toFixed(1)} seconds`;
  if (m.reason === 'glitch') return 'The physics broke, so this fight does not count.';
  if (m.reason === 'destroyed') return m.winner === null ? 'Both robots wrecked each other.' : `${names[1 - m.winner]} was wrecked after ${t}.`;
  if (m.winner === null) return m.reason === 'time' ? 'Time ran out with both robots still in the ring.' : 'Both robots left the ring together.';
  return m.reason === 'time' ? `Time ran out and ${names[m.winner]} was nearer the centre.` : `${names[1 - m.winner]} left the ring after ${t}.`;
}

/** What to say about a robot that has no usable training, or null if it has some. */
export function untrainedNote(r: Pick<RobotRecord, 'brain' | 'outdated'>): string | null {
  if (trained(r.brain)) return null;
  return r.outdated ? 'Its training is from an older version of the game and no longer fits. Train it again.' : 'Needs training before a ranked fight.';
}

/** The rules as the player should know them, always in step with RULES. */
export function rules(): [IconName, string][] {
  const r = RULES, s: [IconName, string][] = [['out', 'First out of the ring loses']];
  if (r.breakForce !== null) s.push(['crack', r.bodyTough === null ? 'Hard hits break parts off' : 'Hard hits break parts. A wrecked body loses']);
  if (r.shrinkStart !== null) s.push(['shrink', `The ring shrinks after ${r.shrinkStart} seconds`]);
  s.push(['clock', r.onTimeout === 'centre' ? `At ${r.timeLimit} seconds, nearest the centre wins` : `At ${r.timeLimit} seconds it is a draw`]);
  return s;
}
