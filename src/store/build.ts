import { BRAINS, type Preset, sameNet, storedNet, trained } from '../core/brains.ts';
import type { Design } from '../core/design.ts';
import { robotXml } from '../core/mjcf.ts';
import { type Brain, type Net, newBrain, STANDARD_NET } from '../core/policy.ts';
import { importRobot, netFault, refitBrain } from './transfer.ts';

export interface Plan { name: string; design?: unknown; fresh?: boolean; /** A brain size by name, instead of `net`. */ brain?: Preset; net?: Partial<Net> }
/** Turns what an agent asked for into a robot. `from`: the robot it starts as, whose training goes along. Throws an Error that says what is wrong. */
export function assemble(a: Plan, from: { design: Design; brain: Brain | null } | null): { design: Design; brain: Brain } {
  if (!a.design && !from) throw new Error('A new robot needs a "design", or "like" to copy one.');
  // The importer drops unknown fields and names what is wrong.
  const design = a.design ? importRobot(JSON.stringify({ format: 'servo-sumo-robot', version: 1, name: a.name, design: a.design })).design : from!.design;
  const motors = robotXml(design, 'a').motors;
  const had = a.fresh ? null : from?.brain ?? null;
  let net: Net | undefined;
  if (a.net && a.brain) throw new Error('Give "brain" or "net", not both.');
  if (a.net || a.brain) {
    const want = a.brain ? BRAINS[a.brain] : { ...STANDARD_NET, ...a.net }, bad = netFault(want, motors.length);
    if (bad) throw new Error(bad);
    net = storedNet(want);
    // Asking for the network it already has changes nothing.
    if (had && !sameNet(net, had.net)) {
      if (trained(had)) throw new Error('A trained brain can\'t change its network. Leave the network out to keep its training, or add "fresh": true to start over without it.');
      return { design, brain: newBrain(motors, 1, true, net) };
    }
  }
  if (!had) return { design, brain: newBrain(motors, 1, true, net) };
  try { return { design, brain: refitBrain(had, design) }; } catch (e) { throw new Error(`${(e as Error).message} Or add "fresh": true to start over with another network.`); }
}
