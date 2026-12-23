/**
 * Does another network shape learn to fight better? Trains one robot from scratch against the three best house robots
 * until it stops improving, and measures it in separate fights against those three and against everyone else.
 *   bun scripts/brain-size.ts --robot dozer --hidden 32,32 --out <folder> [--workers 3] [--max 1000]
 *   bun scripts/brain-size.ts --duel --robot dozer --a 16 --b 32,32 --out <folder>    # afterwards: the same body, brain against brain
 * `--mixed` trains against twelve rivals instead, eight different ones each round, and keeps four that it only meets in the
 * test fights: winning against those shows that what it learned works in general.
 * Each run writes <folder>/<robot>-<hidden>.jsonl and redraws <folder>/index.html. `--hidden none` is a linear brain.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { Arena } from '../src/core/arena.ts';
import { HOUSE } from '../src/core/house.ts';
import type { Fighter } from '../src/core/match.ts';
import { loadPhysics } from '../src/core/physics.ts';
import { type Brain, type Net, newBrain } from '../src/core/policy.ts';
import { RULES } from '../src/core/rules.ts';
import { type Drill, Trainer } from '../src/core/training.ts';
import { nodePool } from '../src/workers/node-pool.ts';
import { draw } from './brain-size-chart.ts';
import type { Bout, Fight } from './fight-worker.ts';
import { args, brainFor, load } from './lib.ts';

const a = args(), dir = a.out, id = a.robot, workers = +(a.workers ?? 3), seed = +(a.seed ?? 1);
if (!dir || !id) throw new Error('--robot and --out are needed');
mkdirSync(dir, { recursive: true });
const every = +(a.every ?? 25), min = +(a.min ?? 400), max = +(a.max ?? 1000), patience = +(a.patience ?? 200), fights = +(a.fights ?? 600), GAIN = 3;
const file = load('public/house-brains.json'), design = HOUSE.find(h => h.id === id)!.design;
const top = Object.entries(file.robots).filter(([k]) => k !== id && HOUSE.some(h => h.id === k)).sort((x, y) => y[1].elo - x[1].elo).slice(0, 3).map(([k]) => k);
const fighter = async (k: string): Promise<Fighter> => ({ design: HOUSE.find(h => h.id === k)!.design, brain: await brainFor(file, k) });
/** Never met in `--mixed` training. From strong to weak, and each with another way to fight. */
const HELD_OUT = ['twister', 'brick', 'beetle', 'boxer'], mixed = !!a.mixed;
if (mixed && HELD_OUT.includes(id)) throw new Error(`${id} is one of the rivals kept for testing`);
const others = HOUSE.map(h => h.id).filter(k => k !== id), known = mixed ? others.filter(k => !HELD_OUT.includes(k)) : top;
const trained = await Promise.all(known.map(fighter)), rest = await Promise.all(others.filter(k => !known.includes(k)).map(fighter));
const groups = mixed ? ['against the 12 rivals it trains with', 'against 4 rivals it never trains with'] : ['against the top three', 'against the other house robots'];

const threads = Array.from({ length: workers }, () => new Worker(new URL('./fight-worker.ts', import.meta.url)));
/** Win rate in percent, draws counting half. Every call with the same `base` uses the same starting positions. */
async function winRate(brain: Brain, rivals: Fighter[], total: number, base: number): Promise<number> {
  const field = [{ design, brain }, ...rivals], each = Math.ceil(total / rivals.length), bouts: Bout[] = [];
  rivals.forEach((_, r) => { for (let s = 0; s < each; s += 25) bouts.push({ a: 0, b: r + 1, seeds: Array.from({ length: Math.min(25, each - s) }, (_, k) => base + s + k) }); });
  let won = 0, n = 0;
  await Promise.all(threads.map(w => new Promise<void>((ok, fail) => {
    const next = () => { const bout = bouts.shift(); if (bout) w.postMessage({ bout, field, rules: RULES }); else { w.removeAllListeners('message'); w.removeAllListeners('error'); ok(); } };
    w.on('error', fail);
    w.on('message', ({ res }: { res: Fight[] }) => { for (const o of res) { won += o.winner === null ? .5 : 1 - o.winner; n++; } next(); });
    next();
  })));
  return 100 * won / n;
}
const brainFile = (hidden: string) => `${dir}/${id}-${hidden.replace(',', 'x')}-s${seed}.brain.json`;

if (a.duel) {
  const [A, B] = [a.a, a.b].map(h => JSON.parse(readFileSync(brainFile(h), 'utf8')) as Brain);
  // Both corners, so that the side they start on cannot matter.
  const [ab, ba] = [await winRate(A, [{ design, brain: B }], fights, 7e6), await winRate(B, [{ design, brain: A }], fights, 7e6)];
  const fresh: Record<string, number[]> = {};
  for (const [h, b] of [[a.a, A], [a.b, B]] as const) fresh[h] = [await winRate(b, trained, fights * 2, 8e6), await winRate(b, rest, fights * 2, 8e6)];
  console.log(JSON.stringify({ id, seed, duel: { [a.a]: (ab + 100 - ba) / 2, [a.b]: (ba + 100 - ab) / 2 }, [`new fights: ${groups.join(', ')}`]: fresh }));
} else {
  const hidden = a.hidden ?? '16', net: Net = { hidden: hidden === 'none' ? [] : hidden.split(',').map(Number), activation: 'tanh', memory: 0 };
  const log = `${dir}/${id}-${hidden.replace(',', 'x')}-s${seed}.jsonl`;
  if (existsSync(log)) throw new Error(`${log} exists already`);
  const body = new Arena(await loadPhysics(), design, { kind: 'none' }), pool = nodePool(workers);
  let brain = newBrain(body.motors[0], seed, true, net);
  body.dispose();
  const basics = +(a.basics ?? 40);
  for (const [drill, n] of [['move', basics], ['push', basics / 2]] as [Drill, number][]) {
    await pool.setJob({ design, motorIds: [], net, drill, sparring: [] });
    const t = new Trainer(pool, brain, seed, { pairs: 24 });
    for (let g = 0; g < n; g++) await t.step();
    brain = t.brain();
  }
  await pool.setJob({ design, motorIds: [], net, drill: 'spar', sparring: trained });
  // The same settings as the house league.
  const t = new Trainer(pool, brain, seed + 1, { ...(mixed && { rivals: trained.length }), pairs: 24, episodes: mixed ? 8 : 4, lr: .03, sigma: .1 }), seen: number[] = [];
  let peak = -Infinity, mark = -Infinity, markAt = 0, sum = 0, stop = '';
  for (let g = 0; ; g++) {
    if (g % every === 0) {
      const now = t.brain(), vsTop = await winRate(now, trained, fights, 5e6), vsRest = await winRate(now, rest, fights, 6e6);
      seen.push(vsTop);
      // One check wobbles by a few points, so judge progress by the last three.
      const smooth = seen.slice(-3).reduce((p, c) => p + c, 0) / Math.min(3, seen.length);
      if (smooth > peak) { peak = smooth; writeFileSync(brainFile(hidden), JSON.stringify(now)); }
      if (smooth > mark + GAIN) { mark = smooth; markAt = g; }
      stop = g >= max ? 'reached the limit' : g >= min && g - markAt >= patience ? 'levelled off' : '';
      appendFileSync(log, `${JSON.stringify({ groups, robot: id, hidden, seed, round: g, top: vsTop, rest: vsRest, spar: g ? sum / every : null, stop })}\n`);
      sum = 0; draw(dir);
      console.log(id, hidden, g, vsTop.toFixed(1), vsRest.toFixed(1), stop);
      if (stop) break;
    }
    sum += (await t.step()).score;
  }
  pool.dispose();
}
threads.forEach(w => void w.terminate());
