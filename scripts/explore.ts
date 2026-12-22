/**
 * Is one kind of build simply best? Trains random legal designs briefly, fights them against the house robots and
 * reports how each part relates to winning. Append several seeds to one file, then summarise:
 *   bun scripts/explore.ts --seed 1 --count 6 --out runs.jsonl
 *   bun scripts/explore.ts --report runs.jsonl
 *   bun scripts/explore.ts --again runs.jsonl --with spinner --count 12 --train-seed 6 --out again.jsonl
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { Arena } from '../src/core/arena.ts';
import { type Design, designStats, getNode, mirrorPath, type PartNode, PARTS, type PartType, setNode, type Size, validateDesign, walk } from '../src/core/design.ts';
import { HOUSE } from '../src/core/house.ts';
import { Match } from '../src/core/match.ts';
import { loadPhysics } from '../src/core/physics.ts';
import { type Brain, newBrain } from '../src/core/policy.ts';
import { Rng } from '../src/core/rng.ts';
import { type Drill, Trainer } from '../src/core/training.ts';
import { nodePool } from '../src/workers/node-pool.ts';
import { args, brainFor, load, rulesFrom } from './lib.ts';

const a = args(), SIZES: Size[] = ['s', 'm', 'l'], TYPES = Object.keys(PARTS).filter(t => t !== 'core') as PartType[];
interface Row { design: Design; score: number; cost: number; kg: number; parts: Partial<Record<PartType, number>>; wins: Record<string, number> }
const has = (r: Row, t: PartType) => (r.parts[t] ?? 0) > 0;
/** How a build gets around: its most common means, or a mix. */
const drive = (r: Row) => { const w = r.parts.wheel ?? 0, l = r.parts.leg ?? 0, g = r.parts.segment ?? 0; return w && l ? 'wheels+legs' : w ? 'wheels' : l ? 'legs' : g ? 'spine' : 'none'; };
/** The balance targets of docs/balance.md. */
const TOOLS: PartType[] = ['wedge', 'flipper', 'hammer', 'fist', 'spinner'];
const text = (d: Design) => { const o: string[] = []; walk(d, (n, p) => o.push(`${p || 'core'}:${n.type}-${n.size}`)); return o.join(' '); };

if (a.report) {
  const rows: Row[] = readFileSync(a.report, 'utf8').trim().split('\n').map(l => JSON.parse(l)), mean = (x: number[]) => (x.length ? x.reduce((p, c) => p + c, 0) / x.length : NaN);
  const line = (n: string, r: Row[]) => console.log(`${n.padEnd(14)} n=${String(r.length).padStart(3)}  mean ${mean(r.map(x => x.score)).toFixed(2)}  best ${Math.max(...r.map(x => x.score)).toFixed(2)}`);
  line('all', rows);
  for (const k of ['wheels', 'wheels+legs', 'legs', 'spine']) line(k, rows.filter(r => drive(r) === k));
  rows.sort((x, y) => y.score - x.score);
  const top = rows.slice(0, Math.ceil(rows.length / 4)), share = (rs: Row[], t: PartType) => `${Math.round(100 * rs.filter(r => has(r, t)).length / rs.length)}%`;
  console.log('\npart        builds   mean win   without   in top quarter');
  for (const t of TYPES) { const w = rows.filter(r => has(r, t)), o = rows.filter(r => !has(r, t)); console.log(`${t.padEnd(10)} ${share(rows, t).padStart(6)}   ${mean(w.map(r => r.score)).toFixed(2).padStart(8)}   ${mean(o.map(r => r.score)).toFixed(2).padStart(7)}   ${share(top, t).padStart(8)}`); }
  line('\nno tool', rows.filter(r => !TOOLS.some(t => has(r, t))));
  for (const [lo, hi] of [[0, 1.5], [1.5, 2.5], [2.5, 3.5], [3.5, 9]]) line(`${lo}-${hi} kg`, rows.filter(r => r.kg >= lo && r.kg < hi));
  console.log(`\nWays of moving in the top ten: ${[...new Set(rows.slice(0, 10).map(drive))].join(', ')}`);
  console.log('\nTop builds'); for (const r of rows.slice(0, 10)) console.log(r.score.toFixed(2), `${r.kg.toFixed(1)}kg`, `${r.cost}pt`, text(r.design));
  process.exit();
}

if (!Number.isInteger(+(a.seed ?? 1))) throw new Error(`--seed must be a whole number, got "${a.seed}"`);
const mj = await loadPhysics(), rules = rulesFrom(a), rng = new Rng(+(a.seed ?? 1) * 7717), file = load(a.in ?? 'public/house-brains.json');
const field = await Promise.all((a['no-house'] ? [] : HOUSE).map(async h => ({ id: h.id, design: h.design, brain: await brainFor(file, h.id) })));
// `--field playoff.json` adds the trained builds of a playoff as opponents; `--no-house` leaves only those.
if (a.field) for (const t of JSON.parse(readFileSync(a.field, 'utf8')) as { name: string; design: Design; brain: Brain }[]) field.push({ id: t.name, design: t.design, brain: t.brain });

/** Keeps bolting on random mirrored parts until the budget is nearly spent. */
function randomDesign(): { design: Design; kg: number } {
  for (;;) {
    let d: Design = { root: { type: 'core', size: SIZES[rng.int(3)] } };
    for (let t = 0; t < 40; t++) {
      const free: string[] = [];
      walk(d, (n, p) => { for (const s of PARTS[n.type].slots) if (!n.slots?.[s]) free.push(p ? `${p}.${s}` : s); });
      const path = free[rng.int(free.length)], type = TYPES[rng.int(TYPES.length)];
      if (!path) continue;
      const node: PartNode = { type, size: SIZES[rng.int(3)], ...(type === 'segment' && { axis: rng.next() < .5 ? 'pitch' : 'yaw' }) };
      let next = setNode(d, path, node);
      const m = mirrorPath(path);
      if (m && getNode(next, m.split('.').slice(0, -1).join('.'))) next = setNode(next, m, node);
      if (validateDesign(next, rules).filter(e => !e.includes('motor.')).length === 0) d = next;
    }
    const s = designStats(d);
    const n: Partial<Record<PartType, number>> = {}; walk(d, x => { n[x.type] = (n[x.type] ?? 0) + 1; });
    // Skip builds that can't travel; they only tell us that standing still loses.
    if (!((n.wheel ?? 0) >= 2 || (n.leg ?? 0) >= 2 || (n.segment ?? 0) >= 3) || validateDesign(d, rules).length) continue;
    const w = new Arena(mj, d, { kind: 'none' }), kg = w.mass(); w.dispose();
    if (kg <= rules.maxMass && s.cost > rules.budget * .75) return { design: d, kg };
  }
}

/** `--again runs.jsonl` retrains the best builds of an earlier run instead, optionally only those `--with` a part. */
function best(): { design: Design; kg: number }[] {
  const rows: Row[] = readFileSync(a.again, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  return rows.filter(r => !a.with || has(r, a.with as PartType)).sort((x, y) => y.score - x.score).slice(0, +(a.count ?? 10));
}
const todo = a.again ? best() : Array.from({ length: +(a.count ?? 10) }, randomDesign), n = +(a.n ?? 8), stages: [Drill, number][] = [['move', +(a.move ?? 24)], ['push', 8], ['spar', +(a.spar ?? 14)]];
await Promise.all(Array.from({ length: +(a.lanes ?? 6) }, async () => {
  const pool = nodePool(1);
  for (let t = todo.shift(); t; t = todo.shift()) {
    const { design, kg } = t, w = new Arena(mj, design, { kind: 'none' });
    let brain = newBrain(w.motors[0], 1); w.dispose();
    for (const [drill, gens] of stages) {
      await pool.setJob({ design, motorIds: brain.motors, drill, sparring: field, rules });
      const tr = new Trainer(pool, brain, +(a['train-seed'] ?? 5), { pairs: 16, episodes: drill === 'spar' ? 4 : 2, sigma: .1, lr: .04 });
      for (let g = 0; g < gens; g++) await tr.step();
      brain = tr.brain();
    }
    const wins: Record<string, number> = {};
    for (const f of field) {
      const m = new Match(mj, { design, brain }, f, 1, rules);
      let s = 0; for (let i = 0; i < n; i++) { m.reset(1000 + i); const o = m.run(); s += o.winner === null ? .5 : 1 - o.winner; }
      m.dispose(); wins[f.id] = s / n;
    }
    const parts: Row['parts'] = {}; walk(design, x => { parts[x.type] = (parts[x.type] ?? 0) + 1; });
    const row: Row = { design, kg, cost: designStats(design).cost, parts, wins, score: Object.values(wins).reduce((p, c) => p + c, 0) / field.length };
    appendFileSync(a.out ?? 'runs.jsonl', JSON.stringify(row) + '\n');
  }
  pool.dispose();
}));
