import { Arena, type Opponent } from './arena.ts';
import type { Design } from './design.ts';
import type { Fighter } from './match.ts';
import type { Mujoco } from './physics.ts';
import { adaptBrain, type Brain, type Net, Policy } from './policy.ts';
import { Rng } from './rng.ts';
import { CONTROL_DT, RULES, type Rules } from './rules.ts';

/** move: chase a moving mark. push: shove a crate out. spar: fight real robots. */
export type Drill = 'move' | 'push' | 'spar';

export interface EvalJob {
  design: Design;
  motorIds: string[];
  /** The shape of the brains to score, if not the standard one. */
  net?: Net;
  drill: Drill;
  sparring: Fighter[];
  rules?: Rules;
}

const EPISODE: Record<Drill, number> = { move: 8, push: 10, spar: Infinity };

/** Scores brains for one job. Lives in a worker; keeps compiled worlds so only the first episode pays for them. */
export class Evaluator {
  private arenas: Arena[] = [];
  private foes: (Policy | null)[] = [];
  private job: EvalJob;
  private rules: Rules;
  constructor(mj: Mujoco, job: EvalJob) {
    this.job = job; this.rules = job.rules ?? RULES;
    const opps: Opponent[] = job.drill === 'move' ? [{ kind: 'none' }]
      : job.drill === 'push' ? [{ kind: 'crate', mass: 1.5 }, { kind: 'crate', mass: 3 }]
      : job.sparring.map(s => ({ kind: 'robot', design: s.design }));
    if (!opps.length) throw new Error('sparring needs at least one partner');
    opps.forEach((o, i) => {
      const a = new Arena(mj, job.design, o, this.rules);
      this.arenas.push(a);
      const foe = o.kind === 'robot' ? job.sparring[i].brain : null;
      this.foes.push(foe && new Policy(a.motors[1].length, adaptBrain(foe, a.motors[1], 1).theta, foe.net));
    });
  }
  dispose() { this.arenas.forEach(a => a.dispose()); }

  /** Mean score over the seeds. Every brain of a generation sees the same seeds, so scores are comparable. */
  score(theta: ArrayLike<number>, seeds: number[]): number { return this.each(theta, seeds).reduce((s, x) => s + x, 0) / seeds.length; }
  /** The score for each seed. */
  each(theta: ArrayLike<number>, seeds: number[]): number[] { return seeds.map(s => this.episode(theta, s)); }

  private episode(theta: ArrayLike<number>, seed: number): number {
    const { drill } = this.job, i = seed % this.arenas.length, arena = this.arenas[i], foe = this.foes[i];
    const me = new Policy(arena.motors[0].length, theta, this.job.net), rng = new Rng(seed ^ 0x5bd1e995), R = this.rules.ringRadius;
    const newTarget = () => { const a = rng.range(0, 2 * Math.PI), r = .8 * R * Math.sqrt(rng.next()); arena.target = { x: r * Math.cos(a), y: r * Math.sin(a) }; };
    if (drill === 'move') newTarget();
    foe?.reset();
    // Some practice fights start already nose to nose, or near the edge, because those moments decide real ones.
    const kind = drill === 'spar' ? rng.int(4) : 3;
    arena.reset(seed, kind === 0 ? .2 : undefined, kind <= 1 ? .3 : 0);
    const gap = () => { const a = arena.pose(0), b = arena.pose(1); return Math.hypot(a.x - b.x, a.y - b.y); };
    let score = 0, dist = gap(), out = arena.pose(1).r;
    const T = Math.min(EPISODE[drill], this.rules.timeLimit), steps = Math.round(T / CONTROL_DT);
    for (let k = 0; k < steps; k++) {
      arena.step(me, foe);
      const o = arena.outcome, a = arena.pose(0);
      if (o && (drill === 'spar' || o.reason !== 'time')) {
        if (o.reason === 'glitch') return -10;
        // A real fight counts for nothing but its result, a little more for a fast win or a late loss.
        return score + (o.winner === null ? 0 : (o.winner === 0 ? 1 : -1) * (4 + 2 * (1 - o.time / T)));
      }
      if (drill === 'spar') continue;
      const d = gap(), r = arena.pose(1).r;
      score += (drill === 'move' ? 2 : 1.2) * (dist - d);
      dist = d;
      if (drill === 'move') { if (d < .14) { score += .5; newTarget(); dist = gap(); } }
      else { score += 3 * (r - out); out = r; }
      let e = 0; for (const u of me.act) e += u * u;
      score -= CONTROL_DT * (.25 * (a.r / R) ** 2 + .5 * (1 - a.up) + .03 * e / Math.max(1, me.m));
    }
    return score;
  }
}

/** Something that can score many brains at once: a worker pool in the browser or in Node. */
export interface ScorePool {
  setJob(job: EvalJob): Promise<void>;
  /** Scores theta + sigma * sign * noise(seed) for each candidate, and plain theta when seed is null. */
  score(theta: Float32Array, sigma: number, candidates: Candidate[], episodeSeeds: number[]): Promise<number[]>;
  /** One brain's score for each seed, in the job that was set last. */
  each(theta: Float32Array, episodeSeeds: number[]): Promise<number[]>;
}
export interface Candidate { seed: number | null; sign: 1 | -1 }

export function perturb(theta: ArrayLike<number>, sigma: number, c: Candidate): Float32Array {
  const out = Float32Array.from(theta);
  if (c.seed === null) return out;
  const rng = new Rng(c.seed);
  for (let i = 0; i < out.length; i++) out[i] += sigma * c.sign * rng.normal();
  return out;
}

export interface Progress { generation: number; /** Of the brain as it was before this round. */ score: number }

/** Running average of noisy scores. Starts as a plain mean, so that the first score counts no more than the others. */
export class Average {
  value = 0;
  /** Standard error of `value`. Means nothing after a single score. */
  error = Infinity;
  private n = 0; private spread = 0; private share = 1;
  add(x: number): this {
    const w = Math.max(.15, 1 / ++this.n), d = x - this.value;
    this.value += w * d; this.spread = (1 - w) * (this.spread + w * d * d); this.share = (1 - w) ** 2 * this.share + w * w;
    this.error = this.n > 1 ? Math.sqrt(this.spread * this.share / (1 - this.share)) : Infinity;
    return this;
  }
}
export interface EsOptions { pairs: number; sigma: number; lr: number; episodes: number }
/** `rivals`: how many sparring partners there are to deal out evenly. Without it chance alone picks them. */
export type TrainerOptions = EsOptions & { rivals?: number };
export const DEFAULT_ES: EsOptions = { pairs: 32, sigma: .08, lr: .04, episodes: 3 };

/** What suits each drill, where it differs from the defaults. */
export const DRILL_ES: Record<Drill, Partial<EsOptions>> = { move: {}, push: {}, spar: { episodes: 5, lr: .025 } };
/** A new robot spends this many rounds on each basic before it starts sparring. */
export const AUTO_BASICS = 40;

/** Evolution strategy: try random nudges to the brain in opposite pairs, then step towards the ones that scored. */
export class Trainer {
  theta: Float32Array;
  generation = 0;
  private m: Float32Array; private v: Float32Array;
  private rng: Rng;
  private pool: ScorePool; private opt: TrainerOptions; private start: Brain;
  /** Rivals still to be met before everyone gets another turn. */
  private deck: number[] = [];
  constructor(pool: ScorePool, brain: Brain, seed: number, opt: Partial<TrainerOptions> = {}) {
    this.pool = pool; this.start = brain; this.opt = { ...DEFAULT_ES, ...opt };
    this.theta = Float32Array.from(brain.theta);
    this.m = new Float32Array(this.theta.length); this.v = new Float32Array(this.theta.length);
    this.rng = new Rng(seed);
  }

  /**
   * Turns episode seeds into ones that bring up rivals like a shuffled deck: all different within a round if there are enough,
   * and nobody again before the others had their turn. The evaluator picks the rival by the seed's remainder.
   */
  private deal(seeds: number[]): number[] {
    const n = this.opt.rivals ?? 0, hand: number[] = [];
    if (n < 2) return seeds;
    return seeds.map(s => {
      if (hand.length === n) hand.length = 0;
      if (!this.deck.length) {
        const all = Array.from({ length: n }, (_, i) => ({ i, k: this.rng.next() })).sort((a, b) => a.k - b.k).map(x => x.i);
        // Whoever was in this round already comes last.
        this.deck = [...all.filter(i => !hand.includes(i)), ...all.filter(i => hand.includes(i))];
      }
      const i = this.deck.shift()!;
      hand.push(i);
      return s - s % n + i;
    });
  }

  /** One generation. */
  async step(): Promise<Progress> {
    const { pairs, sigma, lr, episodes } = this.opt, n = this.theta.length;
    const seed = () => this.rng.int(2 ** 31), seeds = Array.from({ length: pairs }, seed), eps = this.deal(Array.from({ length: episodes }, seed));
    const cands: Candidate[] = [...seeds.flatMap(s => [{ seed: s, sign: 1 }, { seed: s, sign: -1 }] as Candidate[]), { seed: null, sign: 1 }];
    const scores = await this.pool.score(this.theta, sigma, cands, eps), centre = scores.pop()!;
    const order = scores.map((_, i) => i).sort((a, b) => scores[a] - scores[b]), rank = new Float32Array(scores.length);
    // Equal scores share their average rank, or chance would decide which of them to follow.
    for (let from = 0, to = 0; from < order.length; from = to) {
      while (to < order.length && scores[order[to]] === scores[order[from]]) to++;
      for (let r = from; r < to; r++) rank[order[r]] = (from + to - 1) / 2 / (scores.length - 1) - .5;
    }
    const g = new Float32Array(n);
    seeds.forEach((s, p) => {
      const w = rank[2 * p] - rank[2 * p + 1], rng = new Rng(s);
      for (let i = 0; i < n; i++) g[i] += w * rng.normal();
    });
    this.generation++;
    const t = this.generation, scale = 1 / (2 * pairs * sigma);
    for (let i = 0; i < n; i++) {
      const gi = g[i] * scale - .002 * this.theta[i];
      this.m[i] = .9 * this.m[i] + .1 * gi; this.v[i] = .99 * this.v[i] + .01 * gi * gi;
      this.theta[i] += lr * (this.m[i] / (1 - .9 ** t)) / (Math.sqrt(this.v[i] / (1 - .99 ** t)) + 1e-8);
    }
    return { generation: this.generation, score: centre };
  }

  /** The newest brain, ready to save. Whether to keep it is for keep.ts to say. */
  brain(): Brain {
    return { motors: this.start.motors, theta: Array.from(this.theta, x => +x.toFixed(4)), version: this.start.version + 1, generations: this.start.generations + this.generation, ...(this.start.net && { net: this.start.net }) };
  }
}
