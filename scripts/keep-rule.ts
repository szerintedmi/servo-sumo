/**
 * Which brain should training keep? Trains robots, and at several stopping points measures every brain that a rule could
 * choose: in check fights, which rules may look at, and in separate real fights, which only judge them.
 *   bun scripts/keep-rule.ts --out runs.jsonl [--only dozer,worse] [--seeds 1,2,3] [--stops 25,50,100] [--workers 5]
 *   bun scripts/keep-rule.ts --report runs.jsonl[,more.jsonl]
 * Several can run side by side, each with its own seed and file. One seed takes about half an hour.
 * Runs already in the file are skipped, so it can be stopped and started again. Results are in docs/balance.md.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { Arena } from '../src/core/arena.ts';
import { type Design, setNode } from '../src/core/design.ts';
import { HOUSE } from '../src/core/house.ts';
import { FIRST_FIGHTS, lead, points, SURE } from '../src/core/keep.ts';
import type { Fighter } from '../src/core/match.ts';
import { loadPhysics } from '../src/core/physics.ts';
import { adaptBrain, type Brain, newBrain } from '../src/core/policy.ts';
import { RULES } from '../src/core/rules.ts';
import { AUTO_BASICS, type Drill, DRILL_ES, type EsOptions, Trainer } from '../src/core/training.ts';
import { nodePool } from '../src/workers/node-pool.ts';
import type { Bout, Fight } from './fight-worker.ts';
import { args, brainFor, load } from './lib.ts';

/** `picks`: which brain each name stands for, by round. `check`: score of each check fight. `real`: win rate in percent. */
interface Stop { run: string; kind: string; seed: number; stop: number; drill: Drill; picks: Record<string, number>; check: Record<string, number[]>; real: Record<string, number>; roundMs: number; checkMs: number }
const CHECKS = 320;
const a = args();
if (a.report) report(a.report.split(',').flatMap(f => readFileSync(f, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Stop))); else await runs();

async function runs() {
  const file = load('public/house-brains.json'), mj = await loadPhysics(), workers = +(a.workers ?? 5), stops = (a.stops ?? '25,50,100').split(',').map(Number), REAL = +(a.real ?? 40);
  const field = await Promise.all(HOUSE.map(async h => ({ id: h.id, design: h.design, brain: await brainFor(file, h.id) })));
  const house = (id: string) => field.find(f => f.id === id)!, motors = (d: Design) => { const x = new Arena(mj, d, { kind: 'none' }), m = x.motors[0]; x.dispose(); return m; };
  const known = (id: string) => ({ body: id, design: house(id).design, brain: () => house(id).brain });
  /** With a part its brain has never moved. */
  const armed = (id: string, slot: string, type: 'fist' | 'hammer' | 'spinner') => { const design = setNode(house(id).design, slot, { type, size: 'm' }), m = motors(design); return { body: id, design, brain: (s: number) => adaptBrain(house(id).brain, m, s) }; };
  type Case = { kind: string; body: string; design: Design; brain(seed: number): Brain; basics?: boolean; drill?: Drill; opt?: Partial<EsOptions> };
  const cases: Record<string, Case> = {
    ...Object.fromEntries(['dozer', 'mantis'].map(id => [id, { kind: 'trained', ...known(id) }])),
    'dozer+fist': { kind: 'new part', ...armed('dozer', 'front', 'fist') },
    'new knocker': { kind: 'new', ...known('knocker'), basics: true, brain: s => newBrain(motors(house('knocker').design), s) },
    // Steps so big that they can wreck what the robot could do.
    'worse dozer': { kind: 'getting worse', ...known('dozer'), opt: { lr: .3 } },
    'move dozer': { kind: 'move lesson', ...known('dozer'), drill: 'move' },
  };
  const pool = nodePool(workers), threads = Array.from({ length: workers }, () => new Worker(new URL('./fight-worker.ts', import.meta.url)));
  /** Win rate in real fights, draws counting half, against every rival equally often. */
  async function real(design: Design, brain: Brain, rivals: Fighter[]): Promise<number> {
    const all = [{ design, brain }, ...rivals], bouts: Bout[] = [];
    rivals.forEach((_, r) => { for (let s = 0; s < REAL; s += 20) bouts.push({ a: 0, b: r + 1, seeds: Array.from({ length: Math.min(20, REAL - s) }, (_, k) => 9e6 + s + k) }); });
    let won = 0, n = 0;
    await Promise.all(threads.map(w => new Promise<void>((ok, fail) => {
      const next = () => { const bout = bouts.shift(); if (bout) w.postMessage({ bout, field: all, rules: RULES }); else { w.removeAllListeners('message'); w.removeAllListeners('error'); ok(); } };
      w.on('error', fail);
      w.on('message', ({ res }: { res: Fight[] }) => { for (const o of res) { won += o.winner === null ? .5 : 1 - o.winner; n++; } next(); });
      next();
    })));
    return 100 * won / n;
  }
  const seen = new Set(a.out && existsSync(a.out) ? readFileSync(a.out, 'utf8').trim().split('\n').filter(Boolean).map(l => { const s = JSON.parse(l) as Stop; return `${s.run} ${s.seed}`; }) : []);
  for (const seed of (a.seeds ?? '1,2,3').split(',').map(Number)) for (const [run, c] of Object.entries(cases)) {
    if ((a.only && !a.only.split(',').includes(run)) || seen.has(`${run} ${seed}`)) continue;
    const rivals = field.filter(f => f.id !== c.body).map(({ design, brain }) => ({ design, brain })), drill = c.drill ?? 'spar';
    const set = (d: Drill) => pool.setJob({ design: c.design, motorIds: [], drill: d, sparring: d === 'spar' ? rivals : [] });
    let brain = c.brain(seed);
    if (c.basics) for (const d of ['move', 'push'] as const) { await set(d); const t = new Trainer(pool, brain, seed, DRILL_ES[d]); for (let g = 0; g < AUTO_BASICS; g++) await t.step(); brain = t.brain(); }
    const t = new Trainer(pool, brain, seed * 7919, { ...DRILL_ES[drill], ...c.opt, ...(drill === 'spar' && { rivals: rivals.length }) }), thetas = [t.theta.slice()], centre: number[] = [], known = new Map<string, Promise<number>>();
    let ms = 0;
    const out: Stop[] = [];
    for (const stop of stops) {
      await set(drill);
      const from = performance.now(), first = t.generation;
      while (t.generation < stop) { centre.push((await t.step()).score); thetas.push(t.theta.slice()); }
      ms = (performance.now() - from) / (stop - first);
      const mean = (last: number) => { const s = new Float32Array(t.theta.length); for (const x of thetas.slice(-last)) for (let i = 0; i < s.length; i++) s[i] += x[i] / last; return s; };
      const picks: Record<string, number> = { start: 0, newest: stop, old: oldRule(centre), average: averageRule(centre), half: stop / 2 | 0 };
      const theta: Record<string, Float32Array> = { ...Object.fromEntries(Object.entries(picks).map(([k, r]) => [k, thetas[r]])), mean10: mean(10) };
      const s: Stop = { run, kind: c.kind, seed, stop, drill, picks, check: {}, real: {}, roundMs: Math.round(ms), checkMs: 0 };
      // Fights decide what to keep, also after a lesson that has none.
      await set('spar');
      for (const [k, x] of Object.entries(theta)) {
        const then = performance.now();
        if (k !== 'old' && k !== 'average') s.check[k] = (await pool.each(x, Array.from({ length: CHECKS }, (_, i) => 2 ** 30 - 2 ** 30 % rivals.length + i))).map(v => +v.toFixed(2));
        if (k === 'newest') s.checkMs = Math.round(performance.now() - then);
        const key = picks[k] === undefined ? `${k} ${stop}` : String(picks[k]);
        if (!known.has(key)) known.set(key, real(c.design, { ...brain, theta: Array.from(x) }, rivals));
        s.real[k] = +(await known.get(key)!).toFixed(2);
      }
      out.push(s);
      console.log(run, seed, stop, `${s.roundMs} ms a round, ${s.checkMs} ms a check;`, Object.entries(s.real).map(([k, v]) => `${k}${picks[k] === undefined ? '' : `@${picks[k]}`} ${v.toFixed(0)}`).join(' '));
    }
    appendFileSync(a.out, out.map(s => `${JSON.stringify(s)}\n`).join(''));
  }
  pool.dispose(); threads.forEach(w => void w.terminate());
}

/** What the game did before: the best running average, which starts at the first score, unless the newest is close to it. */
function oldRule(scores: number[]): number {
  let smooth = 0, best = -Infinity, at = 0;
  scores.forEach((s, g) => { smooth = g ? .85 * smooth + .15 * s : s; if (smooth >= best) { best = smooth; at = g; } });
  return smooth < best - Math.max(1, Math.abs(best) * .3) ? at : scores.length;
}
/** The same idea repaired: no early averages, no bias towards the first score, and a margin from the measured noise. */
function averageRule(scores: number[]): number {
  const avg: number[] = [];
  let m = 0;
  scores.forEach((s, g) => { m = .85 * m + .15 * s; avg.push(m / (1 - .85 ** (g + 1))); });
  const d = scores.slice(1).map((s, i) => s - scores[i]), noise = Math.sqrt(d.reduce((p, x) => p + x * x, 0) / 2 / d.length) * Math.sqrt(.15 / 1.85);
  let at = 10;
  for (let g = 10; g < avg.length; g++) if (avg[g] >= avg[at]) at = g;
  return avg.at(-1)! < avg[at] - 2 * Math.SQRT2 * noise ? at : scores.length;
}

function report(all: Stop[]) {
  // Every check was fights, also after the move lesson.
  for (const s of all) for (const k in s.check) s.check[k] = points('spar', s.check[k]);
  const mean = (x: number[]) => x.reduce((p, c) => p + c, 0) / x.length, sum = (x: number[]) => mean(x);
  const top = (s: Stop, from: string[], n: number) => from.reduce((b, k) => (sum(s.check[k].slice(0, n)) > sum(s.check[b].slice(0, n)) ? k : b));
  const snaps = ['start', 'half'];
  const back = (to: string, n: number, z: number) => (s: Stop) => (lead(s.check.newest.slice(0, n), s.check[to].slice(0, n)) < -z ? to : 'newest');
  /** Goes back to the snapshot that did best in the first half of the fights, if the other half agrees. */
  const confirmed = (n: number, z: number) => (s: Stop) => { const k = top(s, snaps, n / 2); return lead(s.check.newest.slice(n / 2, n), s.check[k].slice(n / 2, n)) < -z ? k : 'newest'; };
  const rules: Record<string, (s: Stop) => string> = {
    'old rule': () => 'old', 'A newest': () => 'newest', 'B repaired average': () => 'average',
    'in the game: C start, 160 fights, 160 more if behind': s => (lead(s.check.newest.slice(0, FIRST_FIGHTS), s.check.start.slice(0, FIRST_FIGHTS)) < 0 ? back('start', 2 * FIRST_FIGHTS, SURE)(s) : 'newest'),
    ...Object.fromEntries([80, 160, 320].flatMap(n => [1.64, 2.33].map(z => [`C start if better, ${n} fights, z ${z}`, back('start', n, z)]))),
    ...Object.fromEntries([160, 320].flatMap(n => [1.64, 2.33].map(z => [`C start or half, confirmed, ${n} fights, z ${z}`, confirmed(n, z)]))),
    'D best of 3, 160 fights': s => top(s, ['newest', ...snaps], 160), 'E mean of last 10': () => 'mean10',
    'start (for comparison)': () => 'start', 'best of all (cannot be known)': s => Object.keys(s.real).reduce((b, k) => (s.real[k] > s.real[b] ? k : b)),
  };
  const kinds = [...new Set(all.map(s => s.kind))];
  console.log(`| Rule | ${kinds.map(k => `${k} (${all.filter(s => s.kind === k).length})`).join(' | ')} | 5+ points below newest | 5+ below start | went back |\n|---|${kinds.map(() => '---:|').join('')}---:|---:|---:|`);
  for (const [name, rule] of Object.entries(rules)) {
    const got = all.map(s => ({ s, k: rule(s) })), at = (x: typeof got) => mean(x.map(({ s, k }) => s.real[k]));
    const share = (f: (g: (typeof got)[0]) => boolean) => `${got.filter(f).length} of ${got.length}`;
    console.log(`| ${name} | ${kinds.map(k => at(got.filter(g => g.s.kind === k)).toFixed(1)).join(' | ')} | ${share(({ s, k }) => s.real[k] < s.real.newest - 5)} | ${share(({ s, k }) => s.real[k] < s.real.start - 5)} | ${share(({ s, k }) => (s.picks[k] ?? s.stop) !== s.stop)} |`);
  }
  console.log(`\nA check of ${CHECKS} fights took ${mean(all.map(s => s.checkMs / s.roundMs)).toFixed(2)} sparring rounds.`);
}
