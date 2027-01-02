/**
 * The game's own training as the baseline: the same robot, network, first brain and rivals as train.py, for a given time.
 *   bun scripts/world-model/es.ts --robot crab --drill spar --seconds 600 --out <folder> [--workers 14]
 */
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { Arena } from '../../src/core/arena.ts';
import { HOUSE } from '../../src/core/house.ts';
import { loadPhysics } from '../../src/core/physics.ts';
import { type Net, newBrain } from '../../src/core/policy.ts';
import { type Drill, type EsOptions, Trainer } from '../../src/core/training.ts';
import { nodePool } from '../../src/workers/node-pool.ts';
import { args, brainFor, load } from '../lib.ts';
import { KNOWN } from './rivals.ts';

const a = args(), drill = (a.drill ?? 'spar') as Drill, seconds = +(a.seconds ?? 60), seed = +(a.seed ?? 1), every = +(a.every ?? 10), began = performance.now();
const net: Net = { hidden: (a.hidden ?? '32,32').split(',').map(Number), activation: 'tanh', memory: 0 };
const design = HOUSE.find(h => h.id === a.robot)!.design, file = load('public/house-brains.json'), pool = nodePool(+(a.workers ?? 14));
const foes = drill === 'spar' ? await Promise.all(KNOWN.filter(k => k !== a.robot).map(async k => ({ design: HOUSE.find(h => h.id === k)!.design, brain: await brainFor(file, k) }))) : [];
const body = new Arena(await loadPhysics(), design, { kind: 'none' });
let brain = newBrain(body.motors[0], seed, true, net), saved = -Infinity, rounds = 0;
body.dispose(); mkdirSync(a.out, { recursive: true });
const out = `${a.out}/${a.name ?? `es-${a.robot}-${drill}-s${seed}`}.jsonl`, time = () => (performance.now() - began) / 1000;
writeFileSync(out, '');
const keep = (theta: number[]) => { saved = time(); appendFileSync(out, `${JSON.stringify({ seconds: +saved.toFixed(1), rounds, motors: brain.motors, net, theta })}\n`); };
keep(brain.theta);
// As in brain-size.ts --mixed. A drill on its own uses what the game does.
const lessons: [Drill, number, Partial<EsOptions> & { rivals?: number }][] = drill === 'spar'
  ? [['move', 40, { pairs: 24 }], ['push', 20, { pairs: 24 }], ['spar', Infinity, { pairs: 24, episodes: 8, lr: .03, sigma: .1, rivals: foes.length }]] : [[drill, Infinity, {}]];
for (const [what, n, options] of lessons) {
  await pool.setJob({ design, motorIds: brain.motors, net, drill: what, sparring: what === 'spar' ? foes : [] });
  const t = new Trainer(pool, brain, seed + rounds, options);
  while (t.generation < n && time() < seconds) { await t.step(); rounds++; if (time() - saved > every) keep(t.brain().theta); }
  brain = t.brain();
}
keep(brain.theta); pool.dispose();
console.log(out, rounds, 'rounds');
