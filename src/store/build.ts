import type { Design } from '../core/design.ts';
import { robotXml } from '../core/mjcf.ts';
import { type Brain, type Net, NET_LIMITS, newBrain, paramCount, STANDARD_NET } from '../core/policy.ts';
import { importRobot, netProblem, refitBrain } from './transfer.ts';

export interface Plan { name: string; design?: unknown; fresh?: boolean; net?: Partial<Net> }
/** Turns what an agent asked for into a robot. `from`: the robot it starts as, whose training goes along. Throws an Error that says what is wrong. */
export function assemble(a: Plan, from: { design: Design; brain: Brain | null } | null): { design: Design; brain: Brain } {
  if (!a.design && !from) throw new Error('A new robot needs a "design", or "like" to copy one.');
  // The importer drops unknown fields and names what is wrong.
  const design = a.design ? importRobot(JSON.stringify({ format: 'servo-sumo-robot', version: 1, name: a.name, design: a.design })).design : from!.design;
  const motors = robotXml(design, 'a').motors;
  let net: Net | undefined;
  if (a.net) {
    if (from?.brain && !a.fresh) throw new Error('A trained brain can\'t change its network. Add "fresh": true to start over.');
    net = { ...STANDARD_NET, ...a.net } as Net;
    const bad = netProblem(net), n = bad ? 0 : paramCount(motors.length, net);
    if (bad || n > NET_LIMITS.weights) throw new Error(bad ?? `That network has ${n} weights, the limit is ${NET_LIMITS.weights}.`);
  }
  if (!from?.brain || a.fresh) return { design, brain: newBrain(motors, 1, true, net) };
  try { return { design, brain: refitBrain(from.brain, design) }; } catch (e) { throw new Error(`${(e as Error).message} Or add "fresh": true to start over with another network.`); }
}
