import { parentPort } from 'node:worker_threads';
import { Match, type Fighter } from '../src/core/match.ts';
import { loadPhysics } from '../src/core/physics.ts';
import type { Rules } from '../src/core/rules.ts';
export interface Bout { a: number; b: number; seeds: number[] }
const mj = await loadPhysics();
parentPort!.on('message', ({ bout, field, rules }: { bout: Bout; field: Fighter[]; rules: Rules }) => {
  const m = new Match(mj, field[bout.a], field[bout.b], bout.seeds[0], rules);
  const res = bout.seeds.map(s => { m.reset(s); return m.run(); });
  m.dispose();
  parentPort!.postMessage({ bout, res });
});
