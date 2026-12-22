import { parentPort } from 'node:worker_threads';
import type { Outcome } from '../src/core/arena.ts';
import { Match, type Fighter } from '../src/core/match.ts';
import { loadPhysics } from '../src/core/physics.ts';
import { CONTROL_DT, type Rules } from '../src/core/rules.ts';

export interface Bout { a: number; b: number; seeds: number[] }
/** A result and how it came about. Pairs are by side: share of time told to reverse, and parts lost. */
export interface Fight extends Outcome { reverse: [number, number]; lost: [number, number]; locked: number }

/** Runs one fight and watches it. Locked: close together and hardly moving for 0.6 s. */
export function observe(m: Match, seed: number): Fight {
  m.reset(seed);
  const wheels = m.arena.motors.map(ms => ms.flatMap((x, k) => (x.id.endsWith('.roll') ? [k] : []))), back = [0, 0], seen: number[][] = [];
  let steps = 0, locked = 0;
  while (!m.arena.outcome) {
    m.step(); steps++;
    wheels.forEach((w, i) => { if (w.length && w.reduce((s, k) => s + m.policies[i].act[k], 0) / w.length < -.3) back[i]++; });
    const a = m.arena.pose(0), b = m.arena.pose(1), d = Math.hypot(a.x - b.x, a.y - b.y);
    seen.push([d, a.x, a.y]); if (seen.length > .6 / CONTROL_DT) seen.shift();
    const [d0, x0, y0] = seen[0];
    if (seen.length >= .6 / CONTROL_DT - 1 && d < .45 && Math.abs(d - d0) < .02 && Math.hypot(a.x - x0, a.y - y0) < .05) locked++;
  }
  const lost = (i: number) => m.arena.breaks.filter(b => b.side === i).length;
  return { ...m.arena.outcome, reverse: [back[0] / steps, back[1] / steps], lost: [lost(0), lost(1)], locked: locked / steps };
}

const mj = await loadPhysics();
parentPort?.on('message', ({ bout, field, rules }: { bout: Bout; field: Fighter[]; rules: Rules }) => {
  const m = new Match(mj, field[bout.a], field[bout.b], bout.seeds[0], rules);
  const res = bout.seeds.map(s => observe(m, s));
  m.dispose();
  parentPort!.postMessage({ bout, res });
});
