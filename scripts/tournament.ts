/**
 * Round robin between house robots, to judge rules and part costs.
 *   bun scripts/tournament.ts [--n 20] [--rules simple] [--set '{"timeLimit":20}'] [--in file] [--write]
 */
import { Worker } from 'node:worker_threads';
import { designStats } from '../src/core/design.ts';
import { updateElo } from '../src/core/elo.ts';
import { HOUSE } from '../src/core/house.ts';
import { Rng } from '../src/core/rng.ts';
import type { Bout, Fight } from './fight-worker.ts';
import { args, brainFor, load, rulesFrom, save } from './lib.ts';

const a = args(), path = a.in ?? 'public/house-brains.json', n = +(a.n ?? 20), rules = rulesFrom(a), file = load(path);
const field = await Promise.all(HOUSE.map(async h => ({ design: h.design, brain: await brainFor(file, h.id) }))), N = HOUSE.length;
const bouts: Bout[] = [];
for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) bouts.push({ a: i, b: j, seeds: Array.from({ length: n }, (_, k) => 7919 * k + 31 * i + j) });
const all: { a: number; b: number; o: Fight }[] = [];
await Promise.all(Array.from({ length: +(a.workers ?? 12) }, () => new Promise<void>((ok, fail) => {
  const w = new Worker(new URL('./fight-worker.ts', import.meta.url));
  const next = () => { const bout = bouts.shift(); if (bout) w.postMessage({ bout, field, rules }); else { void w.terminate(); ok(); } };
  w.on('error', fail);
  w.on('message', ({ bout, res }: { bout: Bout; res: Fight[] }) => { for (const o of res) all.push({ a: bout.a, b: bout.b, o }); next(); });
  next();
})));

const pts = Array.from({ length: N }, () => new Float64Array(N));
for (const { a, b, o } of all) { const s = o.winner === null ? .5 : 1 - o.winner; pts[a][b] += s / n; pts[b][a] += (1 - s) / n; }
all.sort((x, y) => x.a - y.a || x.b - y.b || x.o.time - y.o.time);
const elo = HOUSE.map(() => ({ elo: 1000, matches: 0 })), rng = new Rng(1);
for (let r = 0; r < 4; r++) {
  const order = all.map(m => ({ m, k: rng.next() })).sort((x, y) => x.k - y.k);
  for (const { m } of order) { const A = elo[m.a], B = elo[m.b]; [A.elo, B.elo] = updateElo(A, B, m.o.winner === null ? .5 : 1 - m.o.winner); A.matches++; B.matches++; }
}
const rank = HOUSE.map((_, i) => i).sort((x, y) => sum(pts[y]) - sum(pts[x]));
function sum(x: ArrayLike<number>) { return Array.from(x).reduce((p, c) => p + c, 0); }
const pct = (x: number) => `${Math.round(100 * x)}%`, share = (f: (o: Fight) => boolean) => pct(all.filter(m => f(m.o)).length / all.length);
/** A robot's average of something counted per side. */
const of = (i: number, k: 'reverse' | 'lost') => { const x = all.flatMap(m => (m.a === i ? [m.o[k][0]] : m.b === i ? [m.o[k][1]] : [])); return sum(x) / x.length; };
console.log(`\n${'robot'.padEnd(9)}cost  score   elo  reverse  lost   ${rank.map(j => HOUSE[j].id.slice(0, 5).padStart(6)).join('')}`);
for (const i of rank) console.log(`${HOUSE[i].id.padEnd(9)}${String(designStats(HOUSE[i].design).cost).padStart(4)}  ${pct(sum(pts[i]) / (N - 1)).padStart(5)}  ${elo[i].elo.toFixed(0).padStart(4)}  ${pct(of(i, 'reverse')).padStart(7)}  ${of(i, 'lost').toFixed(1).padStart(4)}   ${rank.map(j => (i === j ? '-' : pct(pts[i][j])).padStart(6)).join('')}`);
const times = all.map(m => m.o.time).sort((x, y) => x - y);
let cycles = 0;
for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) for (let k = 0; k < N; k++) if (i < j && i < k && pts[i][j] > .55 && pts[j][k] > .55 && pts[k][i] > .55) cycles++;
console.log(`\n${all.length} fights | draws ${share(o => o.winner === null)} | ring-out ${share(o => o.reason === 'ring-out')} | destroyed ${share(o => o.reason === 'destroyed')} | time ${share(o => o.reason === 'time')} | glitches ${share(o => o.reason === 'glitch')}`
  + ` | median ${times[times.length >> 1].toFixed(1)} s | under 2 s ${share(o => o.time < 2)} | rock-paper-scissors loops ${cycles}`
  + ` | parts lost per fight ${(sum(all.map(m => m.o.lost[0] + m.o.lost[1])) / all.length).toFixed(1)} | locked ${pct(sum(all.map(m => m.o.locked)) / all.length)}`
  + ` | best robot's losing matchups ${rank.filter(j => j !== rank[0] && pts[rank[0]][j] < .5).length}`);
if (a.write) { HOUSE.forEach((h, i) => { if (file.robots[h.id]) file.robots[h.id].elo = Math.round(elo[i].elo); }); save(path, file); }
