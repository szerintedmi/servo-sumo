/**
 * Is one kind of build simply best? Trains random legal designs briefly, fights them against the house robots and
 * reports how each part relates to winning. Append several seeds to one file, then summarise:
 *   node scripts/explore.ts --seed 1 --count 6 --out runs.jsonl
 *   node scripts/explore.ts --report runs.jsonl
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { Arena } from '../src/core/arena.ts';
import { canFit, type Design, designStats, getNode, mirrorPath, type PartNode, PARTS, type PartType, setNode, type Size, type SlotName, validateDesign, walk } from '../src/core/design.ts';
import { HOUSE } from '../src/core/house.ts';
import { Match } from '../src/core/match.ts';
import { loadPhysics } from '../src/core/physics.ts';
import { newBrain } from '../src/core/policy.ts';
import { Rng } from '../src/core/rng.ts';
import { DEFAULT_COACHING, type Drill, Trainer } from '../src/core/training.ts';
import { nodePool } from './node-pool.ts';
import { args, brainFor, load, rulesFrom } from './lib.ts';

const a = args(), SIZES: Size[] = ['s', 'm', 'l'], TYPES = Object.keys(PARTS).filter(t => t !== 'core') as PartType[];
interface Row { design: Design; score: number; cost: number; kg: number; parts: Partial<Record<PartType, number>>; wins: Record<string, number> }
const has = (r: Row, t: PartType) => (r.parts[t] ?? 0) > 0;
const drive = (r: Row) => (has(r, 'wheel') ? (has(r, 'leg') ? 'wheels+legs' : 'wheels') : has(r, 'leg') ? 'legs' : 'neither');
const text = (d: Design) => { const o: string[] = []; walk(d, (n, p) => o.push(`${p || 'core'}:${n.type}-${n.size}`)); return o.join(' '); };

if (a.report) {
  const rows: Row[] = readFileSync(a.report, 'utf8').trim().split('\n').map(l => JSON.parse(l)), mean = (x: number[]) => (x.length ? x.reduce((p, c) => p + c, 0) / x.length : NaN);
  const line = (n: string, r: Row[]) => console.log(`${n.padEnd(14)} n=${String(r.length).padStart(3)}  mean ${mean(r.map(x => x.score)).toFixed(2)}  best ${Math.max(...r.map(x => x.score)).toFixed(2)}`);
  line('all', rows);
  for (const k of ['wheels', 'wheels+legs', 'legs', 'neither']) line(k, rows.filter(r => drive(r) === k));
  for (const t of TYPES) { line(`with ${t}`, rows.filter(r => has(r, t))); }
  for (const [lo, hi] of [[0, 1.5], [1.5, 2.5], [2.5, 3.5], [3.5, 9]]) line(`${lo}-${hi} kg`, rows.filter(r => r.kg >= lo && r.kg < hi));
  console.log('\nTop builds'); for (const r of rows.sort((x, y) => y.score - x.score).slice(0, 8)) console.log(r.score.toFixed(2), `${r.kg.toFixed(1)}kg`, `${r.cost}pt`, text(r.design));
  process.exit();
}

if (!Number.isInteger(+(a.seed ?? 1))) throw new Error(`--seed must be a whole number, got "${a.seed}"`);
const mj = await loadPhysics(), rules = rulesFrom(a), rng = new Rng(+(a.seed ?? 1) * 7717), file = load(a.in ?? 'public/house-brains.json');
const field = await Promise.all(HOUSE.map(async h => ({ id: h.id, design: h.design, brain: await brainFor(file, h.id) })));

/** Keeps bolting on random mirrored parts until the budget is nearly spent. */
function randomDesign(): { design: Design; kg: number } {
  for (;;) {
    let d: Design = { root: { type: 'core', size: SIZES[rng.int(3)] } };
    for (let t = 0; t < 40; t++) {
      const free: string[] = [];
      walk(d, (n, p) => { for (const s of PARTS[n.type].slots) if (!n.slots?.[s]) free.push(p ? `${p}.${s}` : s); });
      const path = free[rng.int(free.length)], type = TYPES[rng.int(TYPES.length)];
      if (!path || !canFit(type, path.split('.').pop() as SlotName)) continue;
      const node: PartNode = { type, size: SIZES[rng.int(3)], ...(type === 'segment' && { axis: rng.next() < .5 ? 'pitch' : 'yaw' }) };
      let next = setNode(d, path, node);
      const m = mirrorPath(path);
      if (m && getNode(next, m.split('.').slice(0, -1).join('.'))) next = setNode(next, m, node);
      if (validateDesign(next, rules).filter(e => !e.includes('motor.')).length === 0) d = next;
    }
    const s = designStats(d);
    const n: Partial<Record<PartType, number>> = {}; walk(d, x => { n[x.type] = (n[x.type] ?? 0) + 1; });
    // Skip builds that can't travel; they only tell us that standing still loses.
    if (!((n.wheel ?? 0) >= 2 || (n.leg ?? 0) >= 2 || (n.segment ?? 0) >= 4) || validateDesign(d, rules).length) continue;
    const w = new Arena(mj, d, { kind: 'none' }), kg = w.mass(); w.dispose();
    if (kg <= rules.maxMass && s.cost > rules.budget * .7) return { design: d, kg };
  }
}

const todo = Array.from({ length: +(a.count ?? 10) }, randomDesign), n = +(a.n ?? 8), stages: [Drill, number][] = [['move', 20], ['push', 5], ['spar', +(a.spar ?? 8)]];
await Promise.all(Array.from({ length: +(a.lanes ?? 6) }, async () => {
  const pool = nodePool(1);
  for (let t = todo.shift(); t; t = todo.shift()) {
    const { design, kg } = t, w = new Arena(mj, design, { kind: 'none' });
    let brain = newBrain(w.motors[0], 1); w.dispose();
    for (const [drill, gens] of stages) {
      await pool.setJob({ design, motorIds: brain.motors, drill, coaching: DEFAULT_COACHING, sparring: field, rules });
      const tr = new Trainer(pool, brain, 5, { pairs: 16, episodes: 2, lr: drill === 'spar' ? .025 : .04 });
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
