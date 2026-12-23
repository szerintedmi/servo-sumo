import { Math } from './math.ts';
import type { Motor } from './mjcf.ts';
import { CONTROL_DT } from './rules.ts';
import { Rng } from './rng.ts';

/** Observation values every robot has, whatever its body; two more follow per motor. See Arena.observe. */
export const BASE_OBS = 32;

/** The shape of a brain's network. The game trains the standard one; brains trained elsewhere may bring another. */
export interface Net {
  /** Units in each hidden layer. None at all makes a linear brain. */
  hidden: number[];
  /** What hidden units do with their sum. Outputs are always tanh. */
  activation: 'tanh' | 'relu';
  /** Extra outputs that come back as inputs on the next step, so a brain can remember. */
  memory: number;
}
export const STANDARD_NET: Readonly<Net> = { hidden: [16], activation: 'tanh', memory: 0 };
/** Fights run on the server and replays in browsers, so size has limits. */
export const NET_LIMITS = { layers: 3, units: 128, memory: 32, weights: 10_000 };

/** A trained controller: small network weights plus the motors they belong to. Plain JSON. */
export interface Brain { motors: string[]; theta: number[]; version: number; generations: number; /** Left out for the standard network. */ net?: Net }

/** What a network reads: the observation, then its memory. */
const inputs = (m: number, net: Readonly<Net>) => BASE_OBS + 2 * m + net.memory;
/** Weights into each hidden layer. The first reads the inputs, which start with a 1; later ones get their own 1 before the layer below. */
const widths = (m: number, net: Readonly<Net>) => net.hidden.map((_, i) => (i ? net.hidden[i - 1] + 1 : inputs(m, net)));
/** Layout: each hidden layer, last hidden->output, input->output (direct), then one gait-clock parameter. Memory outputs follow the motors. */
export function paramCount(m: number, net: Readonly<Net> = STANDARD_NET): number {
  const out = m + net.memory;
  return widths(m, net).reduce((s, w, i) => s + w * net.hidden[i], 0) + (net.hidden.at(-1) ?? 0) * out + inputs(m, net) * out + 1;
}

/** Positions in the observation vector that instincts are wired to (see Arena.observe). */
const OBS = { one: 0, left: 12, sin: 21, cos: 22, sinAhead: 24, sinLeft: 25, cosAhead: 26, cosLeft: 27 };

/** What a joint does before any training: legs step in diagonal pairs and steer by stride, spines ripple and curl. */
function instinctWeights(id: string): [number, number][] {
  const keys = id.split('.'), joint = keys.pop()!, slot = keys.at(-1)!;
  const behind = /^(back|bl|br)$/.test(keys[0]) ? -1 : 1;
  if (joint === 'bend') return [[OBS.left, .5 * behind]];
  if (joint === 'arch') { const p = -1.6 * keys.length * behind; return [[OBS.sin, .6 * Math.cos(p)], [OBS.cos, .6 * Math.sin(p)]]; }
  const right = /^(fr|br|right)$/.test(slot), pair = /^(fl|br|front|right)$/.test(slot) ? 1 : -1;
  if (joint === 'swing') { const s = .8 * pair * (right ? 1 : -1); return [[OBS.sinAhead, s], [OBS.sinLeft, right ? s : -s]]; }
  if (joint === 'lift') return [[OBS.one, .3], [OBS.cos, .5 * pair]];
  return [];
}

/**
 * An untrained brain. Legs and spines start with a clumsy walk (`instinct`), because discovering one from
 * nothing takes far longer than improving it (scripts/gait-test.ts). Training is free to reshape it.
 */
export function newBrain(motors: Motor[], seed: number, instinct = true, net?: Net): Brain {
  const m = motors.length, shape = net ?? STANDARD_NET, rng = new Rng(seed), theta = new Array<number>(paramCount(m, shape)).fill(0), n = inputs(m, shape);
  let k = 0;
  widths(m, shape).forEach((w, l) => { for (let i = w * shape.hidden[l]; i > 0; i--) theta[k++] = rng.normal() * (l ? 1 / Math.sqrt(w) : .3); });
  k += (shape.hidden.at(-1) ?? 0) * (m + shape.memory);
  if (instinct) motors.forEach((x, a) => { for (const [i, w] of instinctWeights(x.id)) theta[k + a * n + i] = w; });
  return { motors: motors.map(x => x.id), theta, version: 0, generations: 0, ...(net && { net }) };
}

/** Moves a brain onto an edited body: weights of motors that still exist are kept, new motors start untrained. */
export function adaptBrain(b: Brain, motors: Motor[], seed: number): Brain {
  const ids = motors.map(m => m.id);
  if (ids.length === b.motors.length && ids.every((x, i) => x === b.motors[i])) return b;
  const net = b.net ?? STANDARD_NET, out = newBrain(motors, seed, true, b.net), M = ids.length, O = b.motors.length;
  const nN = inputs(M, net), nO = inputs(O, net), src = ids.map(x => b.motors.indexOf(x));
  /** Where a new input or output was in the old brain, or -1. */
  const from = (i: number) => {
    if (i < BASE_OBS) return i;
    if (i >= BASE_OBS + 2 * M) return i - 2 * M + 2 * O;
    const s = src[Math.floor((i - BASE_OBS) / 2)];
    return s < 0 ? -1 : BASE_OBS + 2 * s + (i - BASE_OBS) % 2;
  };
  const old = (a: number) => (a < M ? src[a] : a - M + O);
  let kN = 0, kO = 0;
  /** Copies one row of weights that reads the inputs. */
  const row = (to: number, at: number) => { for (let i = 0; i < nN; i++) if (from(i) >= 0) out.theta[to + i] = b.theta[at + from(i)]; };
  net.hidden.forEach((units, l) => {
    if (l === 0) { for (let h = 0; h < units; h++) row(kN + h * nN, kO + h * nO); kN += units * nN; kO += units * nO; return; }
    for (let i = units * (net.hidden[l - 1] + 1); i > 0; i--) out.theta[kN++] = b.theta[kO++];
  });
  const H = net.hidden.at(-1) ?? 0, dN = kN + H * (M + net.memory), dO = kO + H * (O + net.memory);
  for (let a = 0; a < M + net.memory; a++) {
    const s = old(a);
    if (s < 0) continue;
    for (let h = 0; h < H; h++) out.theta[kN + a * H + h] = b.theta[kO + s * H + h];
    row(dN + a * nN, dO + s * nO);
  }
  out.theta[out.theta.length - 1] = b.theta[b.theta.length - 1];
  return { ...out, version: b.version, generations: b.generations };
}

/** Runs a brain. Actions are in [-1, 1], one per motor. */
export class Policy {
  readonly m: number;
  readonly n: number;
  theta: ArrayLike<number>;
  phase = 0;
  /** What the body reports. Memory is kept apart, so whoever fills this needn't know of it. */
  readonly obs: Float64Array;
  readonly act: Float64Array;
  private net: Readonly<Net>;
  private x: Float64Array;
  private layers: Float64Array[];
  private memory: Float64Array;
  constructor(m: number, theta: ArrayLike<number>, net: Readonly<Net> = STANDARD_NET) {
    const need = paramCount(m, net);
    if (theta.length !== need) throw new Error(`brain has ${theta.length} weights, body needs ${need}`);
    this.m = m; this.n = inputs(m, net); this.theta = theta; this.net = net;
    this.obs = new Float64Array(BASE_OBS + 2 * m); this.act = new Float64Array(m);
    this.x = new Float64Array(this.n); this.layers = net.hidden.map(u => new Float64Array(u)); this.memory = new Float64Array(net.memory);
  }
  reset() { this.phase = 0; this.act.fill(0); this.memory.fill(0); }
  /** Moves the gait clock on by one control step. */
  protected tick() { const t = this.theta; this.phase += 2 * Math.PI * 1.8 * Math.exp(Math.max(-1.2, Math.min(1, t[t.length - 1]))) * CONTROL_DT; }
  step(): Float64Array {
    const { theta: t, x, n, m, layers, act, memory, net } = this, relu = net.activation === 'relu';
    this.tick();
    x.set(this.obs); x.set(memory, this.obs.length);
    let k = 0, below = x;
    for (let l = 0; l < layers.length; l++) {
      const h = layers[l], w = below.length;
      for (let i = 0; i < h.length; i++) {
        let s = l ? t[k++] : 0;
        for (let j = 0; j < w; j++) s += t[k++] * below[j];
        h[i] = relu ? Math.max(0, s) : Math.tanh(s);
      }
      below = h;
    }
    const H = layers.length ? below.length : 0, outs = m + memory.length, d = k + H * outs;
    for (let a = 0; a < outs; a++) {
      let s = 0;
      for (let i = 0; i < H; i++) s += t[k++] * below[i];
      const o = d + a * n;
      for (let j = 0; j < n; j++) s += t[o + j] * x[j];
      if (a < m) act[a] = Math.tanh(s); else memory[a - m] = Math.tanh(s);
    }
    return act;
  }
}
