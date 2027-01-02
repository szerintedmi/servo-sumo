/**
 * Scores the brains that train.py and es.ts wrote, all in the same episodes of the real game.
 *   bun scripts/world-model/score.ts --robot crab --drill spar --n 480 a.jsonl b.jsonl [--last]
 * Fights are official ones (match.ts), in percent won with draws as half: against the partners it trained with, and against four it never met.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { HOUSE } from '../../src/core/house.ts';
import type { Brain } from '../../src/core/policy.ts';
import { RULES } from '../../src/core/rules.ts';
import type { Drill } from '../../src/core/training.ts';
import { nodePool } from '../../src/workers/node-pool.ts';
import type { Bout, Fight } from '../fight-worker.ts';
import { args, brainFor, load } from '../lib.ts';
import { HELD_OUT, KNOWN } from './rivals.ts';

const a = args(), drill = (a.drill ?? 'spar') as Drill, n = +(a.n ?? 480), base = +(a.base ?? 5e6), workers = +(a.workers ?? 14), files = process.argv.slice(2).filter(f => f.endsWith('.jsonl'));
const design = HOUSE.find(h => h.id === a.robot)!.design, house = load('public/house-brains.json');
const fighter = async (k: string) => ({ design: HOUSE.find(h => h.id === k)!.design, brain: await brainFor(house, k) });
type Row = { seconds: number; motors: string[]; net: Brain['net']; theta: number[] };
const rows = files.flatMap(file => { const all = readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Row); return (a.last ? all.slice(-1) : all).map(r => ({ file, ...r })); });
const result: Record<string, unknown>[] = rows.map(r => ({ file: r.file.split('/').pop(), seconds: r.seconds }));
if (drill === 'spar') {
  const known = KNOWN.filter(k => k !== a.robot), rivals = await Promise.all([...known, ...HELD_OUT].map(fighter)), field = [...rivals, ...rows.map(r => ({ design, brain: { motors: r.motors, net: r.net, theta: r.theta, version: 1, generations: 1 } }))];
  const bouts: Bout[] = [], won = rows.map(() => rivals.map(() => [0, 0]));
  rows.forEach((_, i) => rivals.forEach((_, r) => { const each = Math.ceil(n / (r < known.length ? known.length : HELD_OUT.length)); for (let s = 0; s < each; s += 20) bouts.push({ a: rivals.length + i, b: r, seeds: Array.from({ length: Math.min(20, each - s) }, (_, k) => base + 1000 * r + s + k) }); }));
  await Promise.all(Array.from({ length: workers }, () => new Promise<void>((ok, fail) => {
    const w = new Worker(new URL('../fight-worker.ts', import.meta.url));
    let now: Bout | undefined;
    const send = () => { now = bouts.shift(); if (now) w.postMessage({ bout: { a: 0, b: 1, seeds: now.seeds }, field: [field[now.a], field[now.b]], rules: RULES }); else { void w.terminate(); ok(); } };
    w.on('error', fail);
    w.on('message', ({ res }: { res: Fight[] }) => { const c = won[now!.a - rivals.length][now!.b]; for (const o of res) { c[0] += o.winner === null ? .5 : 1 - o.winner; c[1]++; } send(); });
    send();
  })));
  const rate = (c: number[][]) => +(100 * c.reduce((s, x) => s + x[0], 0) / c.reduce((s, x) => s + x[1], 0)).toFixed(1);
  won.forEach((c, i) => { result[i].known = rate(c.slice(0, known.length)); result[i].unmet = rate(c.slice(known.length)); });
} else {
  const pool = nodePool(workers), seeds = Array.from({ length: n }, (_, i) => base + i);
  await pool.setJob({ design, motorIds: rows[0].motors, net: rows[0].net, drill, sparring: [] });
  for (const [i, r] of rows.entries()) { const s = await pool.each(Float32Array.from(r.theta), seeds); result[i].score = +(s.reduce((x, y) => x + y, 0) / n).toFixed(2); }
  pool.dispose();
}
if (a.out) writeFileSync(a.out, JSON.stringify(result));
for (const r of result) console.log(JSON.stringify(r));
