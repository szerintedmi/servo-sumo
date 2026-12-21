import { Arena } from '../src/core/arena.ts';
import { designStats, validateDesign } from '../src/core/design.ts';
import { HOUSE } from '../src/core/house.ts';
import { loadPhysics } from '../src/core/physics.ts';
import { newBrain } from '../src/core/policy.ts';
import { Trainer, DEFAULT_COACHING } from '../src/core/training.ts';
import { nodePool } from './node-pool.ts';
const mj = await loadPhysics(), pool = nodePool(), gens = +(process.argv[2] ?? 60);
for (const h of HOUSE) {
  const a = new Arena(mj, h.design, { kind: 'none' }); a.reset(1); const z0 = a.pose(0).z;
  for (let i = 0; i < 100; i++) a.step(null, null);
  const s = designStats(h.design), p = a.pose(0);
  console.log(h.id.padEnd(8), 'cost', s.cost, 'motors', s.motors, 'kg', a.mass().toFixed(2), 'z', z0.toFixed(3), '->', p.z.toFixed(3), 'up', p.up.toFixed(2), validateDesign(h.design).join(' '));
  if (!gens) continue;
  await pool.setJob({ design: h.design, motorIds: [], drill: 'move', coaching: DEFAULT_COACHING, sparring: [] });
  const t = new Trainer(pool, newBrain(a.motors[0], 1), 1), t0 = performance.now(), log: string[] = [];
  for (let g = 0; g < gens; g++) { const r = await t.step(); if (g % 10 === 0 || g === gens - 1) log.push(r.score.toFixed(1)); }
  console.log('   ', log.join(' '), `${((performance.now() - t0) / gens).toFixed(0)} ms/gen`);
}
pool.dispose();
