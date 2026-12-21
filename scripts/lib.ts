import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { Arena } from '../src/core/arena.ts';
import { HOUSE } from '../src/core/house.ts';
import { loadPhysics } from '../src/core/physics.ts';
import { adaptBrain, type Brain, newBrain } from '../src/core/policy.ts';
import { RULES, type Rules, SIMPLE_RULES } from '../src/core/rules.ts';

export interface HouseFile { robots: Record<string, { brain: Brain; elo: number }> }

/** `--key value` arguments. */
export function args(): Record<string, string> {
  const a = process.argv.slice(2), out: Record<string, string> = {};
  for (let i = 0; i < a.length; i++) if (a[i].startsWith('--')) out[a[i].slice(2)] = a[i + 1]?.startsWith('--') || a[i + 1] === undefined ? 'true' : a[++i];
  return out;
}
/** `--rules simple|current` plus JSON overrides in `--set '{"timeLimit":20}'`. */
export function rulesFrom(a: Record<string, string>): Rules { return { ...(a.rules === 'simple' ? SIMPLE_RULES : RULES), ...JSON.parse(a.set ?? '{}') }; }

export const load = (f: string): HouseFile => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : { robots: {} });
export const save = (f: string, h: HouseFile) => writeFileSync(f, JSON.stringify(h));

export async function brainFor(file: HouseFile, id: string): Promise<Brain> {
  const h = HOUSE.find(x => x.id === id)!, a = new Arena(await loadPhysics(), h.design, { kind: 'none' }), m = a.motors[0];
  a.dispose();
  const b = file.robots[id]?.brain;
  return b ? adaptBrain(b, m, 1) : newBrain(m, 1);
}
