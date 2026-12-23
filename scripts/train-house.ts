/**
 * Trains the house robots as a league, several side by side.
 *   bun scripts/train-house.ts --fresh                               # from nothing: move, push, then spar
 *   bun scripts/train-house.ts --rounds 4 --gens 15 [--only dozer,crab] [--out public/house-brains.json]
 * In every sparring round each robot fights everyone's brain from the round before, plus a few older ones, so a trick
 * that only beats today's rivals doesn't last.
 */
import { HOUSE } from '../src/core/house.ts';
import type { Fighter } from '../src/core/match.ts';
import type { Brain } from '../src/core/policy.ts';
import { Rng } from '../src/core/rng.ts';
import { type Drill, type EsOptions, Trainer } from '../src/core/training.ts';
import { nodePool } from '../src/workers/node-pool.ts';
import { args, brainFor, load, rulesFrom, save } from './lib.ts';

const a = args(), out = a.out ?? 'public/house-brains.json', gens = +(a.gens ?? 15), rounds = +(a.rounds ?? 4), rules = rulesFrom(a), rng = new Rng(+(a.seed ?? Date.now() % 1e6));
const file = a.fresh ? { robots: {} } : load(out), team = HOUSE.filter(h => !a.only || a.only.split(',').includes(h.id));
if (a.fresh) { const f = load(out); f.robots = Object.fromEntries(Object.entries(f.robots).filter(([id]) => HOUSE.some(h => h.id === id) && !team.some(h => h.id === id))); save(out, f); }
const field = await Promise.all(HOUSE.map(async h => ({ id: h.id, design: h.design, brain: await brainFor(file, h.id) }))), past: Fighter[] = [];
const lanes = Array.from({ length: +(a.lanes ?? 6) }, () => nodePool(+(a.workers ?? 2)));

/** One drill for everyone; the new brains only count once all are done. */
async function round(name: string, drill: Drill, n: number, opt: Partial<EsOptions>) {
  const todo = [...team], learned = new Map<string, Brain>(), note: string[] = [];
  const old = past.map(p => ({ p, k: rng.next() })).sort((x, y) => x.k - y.k).slice(0, 4).map(x => x.p);
  await Promise.all(lanes.map(async pool => {
    for (let h = todo.shift(); h; h = todo.shift()) {
      const me = field.find(f => f.id === h.id)!, sparring = drill === 'spar' ? [...field.filter(f => f !== me), ...old] : [];
      await pool.setJob({ design: h.design, motorIds: me.brain.motors, drill, sparring, rules });
      const t = new Trainer(pool, me.brain, rng.int(2 ** 31), { ...opt, rivals: sparring.length }), log: number[] = [];
      for (let g = 0; g < n; g++) log.push((await t.step()).score);
      const avg = (x: number[]) => (x.reduce((p, c) => p + c, 0) / x.length).toFixed(1);
      learned.set(h.id, t.brain()); note.push(`${h.id} ${avg(log.slice(0, 4))}>${avg(log.slice(-4))}`);
    }
  }));
  for (const f of field) { const b = learned.get(f.id); if (b) { if (drill === 'spar') past.push({ design: f.design, brain: f.brain }); f.brain = b; } }
  // Merge, so runs over different robots can share one file.
  const now = load(out);
  for (const f of field) if (learned.has(f.id)) now.robots[f.id] = { brain: f.brain, elo: now.robots[f.id]?.elo ?? 1000 };
  save(out, now);
  console.log(`${name}: ${note.join(', ')}`);
}

if (a.fresh) { await round('move', 'move', +(a.basics ?? 40), { pairs: 24 }); await round('push', 'push', +(a.basics ?? 40) / 2, { pairs: 24 }); }
for (let r = 1; r <= rounds; r++) await round(`round ${r}`, 'spar', gens, { pairs: +(a.pairs ?? 24), episodes: 4, lr: +(a.lr ?? .03), sigma: +(a.sigma ?? .1) });
lanes.forEach(p => p.dispose());
