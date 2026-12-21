import type { Motor } from './mjcf.ts';
import { CONTROL_DT } from './rules.ts';
import { Rng } from './rng.ts';

/** Observation values every robot has, whatever its body; two more follow per motor. See Arena.observe. */
export const BASE_OBS = 24;
export const HIDDEN = 16;

/** A trained controller: small network weights plus the motors they belong to. Plain JSON. */
export interface Brain { motors: string[]; theta: number[]; version: number; generations: number }

const obsSize = (m: number) => BASE_OBS + 2 * m;
/** Layout: input->hidden, hidden->output, input->output (direct), then one gait-clock parameter. */
export const paramCount = (m: number) => obsSize(m) * HIDDEN + HIDDEN * m + obsSize(m) * m + 1;

export function newBrain(motors: Motor[], seed: number): Brain {
  const m = motors.length, rng = new Rng(seed), theta = new Array<number>(paramCount(m)).fill(0);
  for (let i = 0; i < obsSize(m) * HIDDEN; i++) theta[i] = rng.normal() * 0.3;
  return { motors: motors.map(x => x.id), theta, version: 0, generations: 0 };
}

/** Moves a brain onto an edited body: weights of motors that still exist are kept, new motors start neutral. */
export function adaptBrain(b: Brain, motors: Motor[], seed: number): Brain {
  const ids = motors.map(m => m.id);
  if (ids.length === b.motors.length && ids.every((x, i) => x === b.motors[i])) return b;
  const out = newBrain(motors, seed), M = ids.length, O = b.motors.length;
  const nN = obsSize(M), nO = obsSize(O);
  const src = ids.map(x => b.motors.indexOf(x));
  const from = (i: number) => {
    if (i < BASE_OBS) return i;
    const s = src[Math.floor((i - BASE_OBS) / 2)];
    return s < 0 ? -1 : BASE_OBS + 2 * s + (i - BASE_OBS) % 2;
  };
  for (let h = 0; h < HIDDEN; h++) for (let i = 0; i < nN; i++) if (from(i) >= 0) out.theta[h * nN + i] = b.theta[h * nO + from(i)];
  const hN = nN * HIDDEN, hO = nO * HIDDEN, dN = hN + HIDDEN * M, dO = hO + HIDDEN * O;
  for (let a = 0; a < M; a++) {
    const s = src[a];
    if (s < 0) continue;
    for (let h = 0; h < HIDDEN; h++) out.theta[hN + a * HIDDEN + h] = b.theta[hO + s * HIDDEN + h];
    for (let i = 0; i < nN; i++) if (from(i) >= 0) out.theta[dN + a * nN + i] = b.theta[dO + s * nO + from(i)];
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
  readonly obs: Float64Array;
  readonly act: Float64Array;
  private h = new Float64Array(HIDDEN);
  constructor(m: number, theta: ArrayLike<number>) {
    if (theta.length !== paramCount(m)) throw new Error(`brain has ${theta.length} weights, body needs ${paramCount(m)}`);
    this.m = m; this.n = obsSize(m); this.theta = theta;
    this.obs = new Float64Array(this.n); this.act = new Float64Array(m);
  }
  reset() { this.phase = 0; this.act.fill(0); }
  step(): Float64Array {
    const { theta: t, obs, n, m, h, act } = this;
    this.phase += 2 * Math.PI * 1.8 * Math.exp(Math.max(-1.2, Math.min(1, t[t.length - 1]))) * CONTROL_DT;
    let k = 0;
    for (let i = 0; i < HIDDEN; i++) { let s = 0; for (let j = 0; j < n; j++) s += t[k++] * obs[j]; h[i] = Math.tanh(s); }
    const d = k + HIDDEN * m;
    for (let a = 0; a < m; a++) {
      let s = 0;
      for (let i = 0; i < HIDDEN; i++) s += t[k++] * h[i];
      const o = d + a * n;
      for (let j = 0; j < n; j++) s += t[o + j] * obs[j];
      act[a] = Math.tanh(s);
    }
    return act;
  }
}
