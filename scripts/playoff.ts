/**
 * Do the best random builds beat each other, or does one simply win? Trains the top builds of an explore run, then holds
 * a round robin between them and the house robots.
 *   bun scripts/playoff.ts --from runs.jsonl [--top 10] [--spar 60] [--league 20] [--n 20] [--out playoff.json]
 * After sparring with the house robots they also train against each other for `--league` rounds.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { Arena } from '../src/core/arena.ts';
import { type Design, walk } from '../src/core/design.ts';
import { HOUSE } from '../src/core/house.ts';
import { loadPhysics } from '../src/core/physics.ts';
import { type Brain, newBrain } from '../src/core/policy.ts';
import { type Drill, Trainer } from '../src/core/training.ts';
import type { Bout, Fight } from './fight-worker.ts';
import { args, brainFor, load, rulesFrom } from './lib.ts';
import { nodePool } from '../src/workers/node-pool.ts';

const a = args(), rules = rulesFrom(a), n = +(a.n ?? 20), mj = await loadPhysics(), file = load(a.in ?? 'public/house-brains.json');
const house = await Promise.all(HOUSE.map(async h => ({ name: h.id, design: h.design, brain: await brainFor(file, h.id) })));
const rows = (readFileSync(a.from, 'utf8').trim().split('\n').map(l => JSON.parse(l)) as { design: Design; score: number }[]).sort((x, y) => y.score - x.score).slice(0, +(a.top ?? 10));
const team = rows.map((r, i) => {
  const w = new Arena(mj, r.design, { kind: 'none' }), brain: Brain = newBrain(w.motors[0], 1);
  w.dispose();
  return { name: `#${i + 1}`, design: r.design, brain };
});

async function train(stages: [Drill, number][], sparring: (me: typeof team[number]) => typeof house) {
  const todo = [...team], learned = new Map<string, Brain>();
  await Promise.all(Array.from({ length: +(a.lanes ?? 5) }, async () => {
    const pool = nodePool(+(a.workers ?? 3));
    for (let t = todo.shift(); t; t = todo.shift()) {
      let brain = t.brain;
      for (const [drill, gens] of stages) {
        await pool.setJob({ design: t.design, motorIds: brain.motors, drill, sparring: drill === 'spar' ? sparring(t) : [], rules });
        const tr = new Trainer(pool, brain, +(a.seed ?? 7), { pairs: 16, episodes: drill === 'spar' ? 4 : 2, sigma: .1, lr: .04 });
        for (let g = 0; g < gens; g++) await tr.step();
        brain = tr.brain();
      }
      learned.set(t.name, brain);
    }
    pool.dispose();
  }));
  for (const t of team) t.brain = learned.get(t.name)!;
}
await train([['move', 24], ['push', 8], ['spar', +(a.spar ?? 60)]], () => house);
for (let r = 0; r < 2; r++) await train([['spar', +(a.league ?? 20) / 2]], me => [...house, ...team.filter(t => t !== me)]);
writeFileSync(a.out ?? 'playoff.json', JSON.stringify(team));

const field = [...team, ...house], N = field.length, bouts: Bout[] = [], pts = Array.from({ length: N }, () => new Float64Array(N));
for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) bouts.push({ a: i, b: j, seeds: Array.from({ length: n }, (_, k) => 7919 * k + 31 * i + j) });
await Promise.all(Array.from({ length: 12 }, () => new Promise<void>((ok, fail) => {
  const w = new Worker(new URL('./fight-worker.ts', import.meta.url));
  const next = () => { const bout = bouts.shift(); if (bout) w.postMessage({ bout, field, rules }); else { void w.terminate(); ok(); } };
  w.on('error', fail);
  w.on('message', ({ bout, res }: { bout: Bout; res: Fight[] }) => { for (const o of res) { const s = o.winner === null ? .5 : 1 - o.winner; pts[bout.a][bout.b] += s / n; pts[bout.b][bout.a] += (1 - s) / n; } next(); });
  next();
})));
const T = team.length, avg = (i: number, from: number, to: number) => { let s = 0, c = 0; for (let j = from; j < to; j++) if (j !== i) { s += pts[i][j]; c++; } return s / c; }, pct = (x: number) => `${Math.round(100 * x)}%`.padStart(5);
const order = field.map((_, i) => i).sort((x, y) => avg(y, 0, N) - avg(x, 0, N));
console.log(`\n${''.padEnd(9)} all  vs top  vs house  loses to   ${team.map(t => t.name.padStart(5)).join('')}`);
for (const i of order) console.log(`${field[i].name.padEnd(8)}${pct(avg(i, 0, N))}   ${pct(avg(i, 0, T))}     ${pct(avg(i, T, N))}  ${String(field.filter((_, j) => j !== i && pts[i][j] < .5).length).padStart(8)}   ${team.map((_, j) => (i === j ? '    -' : pct(pts[i][j]))).join('')}`);
team.forEach(t => { const o: string[] = []; walk(t.design, (x, p) => o.push(`${p || 'core'}:${x.type}-${x.size}`)); console.log(t.name, o.join(' ')); });
