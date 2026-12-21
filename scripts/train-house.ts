/**
 * Trains the house robots one stage at a time, several robots side by side.
 *   node scripts/train-house.ts --drill move|push|spar --gens 60 [--only dozer,crab] [--out public/house-brains.json]
 * Repeat `--drill spar` for more rounds: each round spars against everyone's brain from the round before.
 */
import { HOUSE } from '../src/core/house.ts';
import { DEFAULT_COACHING, type Drill, Trainer } from '../src/core/training.ts';
import { nodePool } from './node-pool.ts';
import { args, brainFor, load, rulesFrom, save } from './lib.ts';

const a = args(), out = a.out ?? 'public/house-brains.json', drill = (a.drill ?? 'spar') as Drill, gens = +(a.gens ?? 60);
const lanes = +(a.lanes ?? 7), perLane = +(a.workers ?? 2), seed = +(a.seed ?? Date.now() % 1e6), rules = rulesFrom(a);
const file = load(out), todo = HOUSE.filter(h => !a.only || a.only.split(',').includes(h.id));
const done: string[] = [];
const field = await Promise.all(HOUSE.map(async h => ({ id: h.id, design: h.design, brain: await brainFor(file, h.id) })));

await Promise.all(Array.from({ length: lanes }, async () => {
  const pool = nodePool(perLane);
  for (let h = todo.shift(); h; h = todo.shift()) {
    const me = field.find(f => f.id === h.id)!, sparring = field.filter(f => f.id !== h.id);
    await pool.setJob({ design: h.design, motorIds: me.brain.motors, drill, coaching: DEFAULT_COACHING, sparring, rules });
    const t = new Trainer(pool, me.brain, seed, { pairs: +(a.pairs ?? 24), episodes: drill === 'spar' ? 4 : 3, lr: drill === 'spar' ? .025 : .04 }), log: number[] = [];
    for (let g = 0; g < gens; g++) log.push((await t.step()).score);
    const avg = (x: number[]) => (x.reduce((p, c) => p + c, 0) / x.length).toFixed(1);
    console.log(`${h.id.padEnd(8)} ${drill} ${avg(log.slice(0, 5))} -> ${avg(log.slice(-5))}`);
    file.robots[h.id] = { brain: t.brain(), elo: file.robots[h.id]?.elo ?? 1000 };
    done.push(h.id);
  }
  pool.dispose();
}));
// Merge, so runs over different robots can share one file.
const now = load(out);
for (const id of done) now.robots[id] = file.robots[id];
save(out, now);
