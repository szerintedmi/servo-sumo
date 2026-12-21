/** Does the starting rhythm help? Same robots and seeds, with and without it. */
import { Arena } from '../src/core/arena.ts';
import { HOUSE } from '../src/core/house.ts';
import { loadPhysics } from '../src/core/physics.ts';
import { newBrain } from '../src/core/policy.ts';
import { DEFAULT_COACHING, Trainer } from '../src/core/training.ts';
import { nodePool } from './node-pool.ts';
const mj = await loadPhysics(), jobs = ['crab', 'spider', 'noodle', 'bulldog', 'centaur'].flatMap(id => [true, false].map(on => ({ id, on })));
await Promise.all(jobs.map(async ({ id, on }) => {
  const pool = nodePool(1), design = HOUSE.find(h => h.id === id)!.design, a = new Arena(mj, design, { kind: 'none' });
  await pool.setJob({ design, motorIds: [], drill: 'move', coaching: DEFAULT_COACHING, sparring: [] });
  const t = new Trainer(pool, newBrain(a.motors[0], 1, on), 1, { pairs: 20 }), log: number[] = [];
  for (let g = 0; g < 26; g++) log.push((await t.step()).score);
  console.log(id.padEnd(8), on ? 'rhythm' : 'none  ', [0, 6, 13, 20].map(i => (log.slice(i, i + 6).reduce((p, c) => p + c, 0) / 6).toFixed(1)).join(' '));
  pool.dispose();
}));
