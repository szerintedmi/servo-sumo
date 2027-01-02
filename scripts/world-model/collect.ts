/**
 * Plays practice episodes with a given brain and logs the raw physics states, for train.py. One JSON request per line in,
 * a block of float32 records out. Started by train.py:
 *   bun scripts/world-model/collect.ts --robot crab --drill spar --envs 32
 */
import { createInterface } from 'node:readline';
import { Arena } from '../../src/core/arena.ts';
import { HOUSE } from '../../src/core/house.ts';
import type { Motor } from '../../src/core/mjcf.ts';
import { loadPhysics } from '../../src/core/physics.ts';
import { type Net, newBrain, Policy } from '../../src/core/policy.ts';
import { Rng } from '../../src/core/rng.ts';
import { RULES } from '../../src/core/rules.ts';
import { args, brainFor, load } from '../lib.ts';
import { KNOWN } from './rivals.ts';

/** Joints and motors per robot in a record; smaller robots leave the rest at 0. */
const NJ = 14, M = 12, SIDE = 15 + 2 * NJ + M, REC = 2 * SIDE + 6 + 3 * M;
interface Inner { bots: { qpos: number; qvel: number; motors: Motor[]; jq: number[]; jv: number[]; off: boolean[]; beat: number[]; worn: number; geoms: number[] }[] }

/** Acts with noise: `after` adds it to the motor command, otherwise before the tanh, as PPO wants it. */
class Noisy extends Policy {
  noise = 0; after = true; rng = new Rng(1); raw = new Float64Array(M);
  override step() {
    const act = super.step();
    for (let i = 0; i < act.length; i++) {
      const n = this.noise * this.rng.normal();
      if (this.after) { act[i] = Math.max(-1, Math.min(1, act[i] + n)); this.raw[i] = act[i]; }
      else { this.raw[i] = Math.atanh(Math.max(-.999999, Math.min(.999999, act[i]))) + n; act[i] = Math.tanh(this.raw[i]); }
    }
    return act;
  }
}

const a = args(), drill = a.drill ?? 'spar', envs = +(a.envs ?? 32), rng = new Rng(+(a.seed ?? 1)), mj = await loadPhysics();
const net: Net = { hidden: (a.hidden ?? '32,32').split(',').map(Number), activation: 'tanh', memory: 0 };
const file = load('public/house-brains.json'), design = HOUSE.find(h => h.id === a.robot)!.design;
const names = drill === 'spar' ? KNOWN.filter(k => k !== a.robot) : [];
const foes = await Promise.all(names.map(async k => ({ design: HOUSE.find(h => h.id === k)!.design, brain: await brainFor(file, k) })));

interface Env { arena: Arena; me: Noisy; foe: Policy | null; id: number; passive: number[][] }
const idle: Env[][] = (foes.length ? foes : [0]).map(() => []);
let theta: number[] = [], next = Math.floor(rng.next() * 1000);
function make(id: number): Env {
  const f = foes[id], arena = new Arena(mj, design, f ? { kind: 'robot', design: f.design } : { kind: 'none' }), { bots } = arena as unknown as Inner, m = arena.model;
  const passive = bots.map(b => {
    const root = m.body_rootid[m.geom_bodyid[b.geoms[0]]];
    return Array.from({ length: m.njnt }, (_, j) => j).filter(j => m.body_rootid[m.jnt_bodyid[j]] === root && m.jnt_type[j] !== 0 && !b.jq.includes(m.jnt_qposadr[j]));
  });
  if (bots.some((b, i) => b.jq.length + passive[i].length > NJ)) throw new Error('too many joints');
  return { arena, id, passive, me: new Noisy(arena.motors[0].length, theta, net), foe: f ? new Policy(f.brain.motors.length, f.brain.theta, f.brain.net) : null };
}
const mark = (e: Env) => { const t = rng.range(0, 2 * Math.PI), r = .8 * RULES.ringRadius * Math.sqrt(rng.next()); e.arena.target = { x: r * Math.cos(t), y: r * Math.sin(t) }; };
function begin(): Env {
  const id = next++ % idle.length, e = idle[id].pop() ?? make(id), kind = drill === 'spar' ? rng.int(4) : 3;
  e.me.reset(); e.foe?.reset(); e.me.rng = new Rng(rng.int(2 ** 31));
  if (!e.foe) mark(e);
  // The same starts as sparring in training.ts.
  e.arena.reset(rng.int(2 ** 31), kind === 0 ? .2 : undefined, kind <= 1 ? .3 : 0);
  return e;
}

function side(e: Env, i: number, out: Float32Array, k: number) {
  const { data, model } = e.arena, b = (e.arena as unknown as Inner).bots[i], q = data.qpos, v = data.qvel;
  if (!b) { out[k] = e.arena.target.x; out[k + 1] = e.arena.target.y; out[k + 3] = 1; return; }
  for (let j = 0; j < 7; j++) out[k + j] = q[b.qpos + j];
  for (let j = 0; j < 6; j++) out[k + 7 + j] = v[b.qvel + j];
  out[k + 13] = b.worn; out[k + 14] = Math.max(0, ...b.beat);
  const Q = k + 15, V = Q + NJ, O = V + NJ;
  b.motors.forEach((m, j) => {
    // As in Arena.observe, except that lost motors are 0 here and have a flag.
    out[O + j] = +b.off[j];
    if (b.off[j]) return;
    out[Q + j] = m.kind === 'servo' ? q[b.jq[j]] : m.kind === 'slide' ? q[b.jq[j]] / m.hi : 0;
    out[V + j] = v[b.jv[j]] * (m.kind === 'servo' ? .1 : m.kind === 'slide' ? .5 : .05);
  });
  e.passive[i].forEach((j, n) => { out[Q + b.motors.length + n] = q[model.jnt_qposadr[j]]; out[V + b.motors.length + n] = .1 * v[model.jnt_dofadr[j]]; });
}

{
  const body = new Arena(mj, design, { kind: 'none' }), first = newBrain(body.motors[0], +(a.init ?? 1), true, net);
  theta = first.theta;
  process.stdout.write(`${JSON.stringify({ rec: REC, side: SIDE, nj: NJ, m: M, motors: first.motors, theta, net, foes: names, foe: foes.map(f => ({ m: f.brain.motors.length, theta: f.brain.theta, net: f.brain.net ?? null })) })}\n`);
  body.dispose();
}
let live: Env[] = [];
for await (const line of createInterface({ input: process.stdin })) {
  const q = JSON.parse(line) as { theta: number[]; steps: number; noise: number[]; after: boolean; obs?: boolean };
  theta = q.theta;
  if (!live.length) live = Array.from({ length: envs }, begin);
  const width = REC + (q.obs ? 2 * (32 + 2 * M) : 0), out = new Float32Array(q.steps * envs * width);
  for (let t = 0; t < q.steps; t++) for (let i = 0; i < envs; i++) {
    const e = live[i], k = (t * envs + i) * width, x = k + 2 * SIDE;
    e.me.theta = theta; e.me.noise = q.noise[i]; e.me.after = q.after;
    side(e, 0, out, k); side(e, 1, out, k + SIDE);
    out[x] = e.arena.time; out[x + 1] = e.me.phase; out[x + 2] = e.foe?.phase ?? 0; out[x + 3] = e.id;
    e.arena.step(e.me, e.foe);
    const o = e.arena.outcome, end = !!o || (drill === 'move' && e.arena.time >= 8 - 1e-9);
    // 1: decided, 2: only the drill's time was up.
    out[x + 4] = end ? (o && !(drill === 'move' && o.reason === 'time') ? 1 : 2) : 0;
    out[x + 5] = o && o.winner !== null && o.reason !== 'glitch' ? (o.winner === 0 ? 1 : -1) : 0;
    out.set(e.me.act, x + 6); if (e.foe) out.set(e.foe.act, x + 6 + M); out.set(e.me.raw, x + 6 + 2 * M);
    if (q.obs) { out.set(e.me.obs, k + REC); if (e.foe) out.set(e.foe.obs, k + REC + 32 + 2 * M); }
    if (end) { idle[e.id].push(e); live[i] = begin(); }
    else if (drill === 'move') { const p = e.arena.pose(0), g = e.arena.target; if (Math.hypot(p.x - g.x, p.y - g.y) < .14) mark(e); }
  }
  await new Promise<void>(ok => { if (process.stdout.write(new Uint8Array(out.buffer))) ok(); else process.stdout.once('drain', () => ok()); });
}
