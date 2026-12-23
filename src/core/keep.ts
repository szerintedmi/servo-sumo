import type { Brain } from './policy.ts';
import type { Drill, ScorePool } from './training.ts';

/**
 * Which brain to keep when training ends. The newest, unless it does clearly worse than the one training began with. Training
 * scores can't tell: each round meets other partners. So both play the same fights. docs/balance.md has the comparison
 * with other rules. Nothing here depends on how the brains were trained.
 */

/** Fights for each brain: this many at first, and as many again if the newest is behind after those. */
export const FIRST_FIGHTS = 160;
/** How sure it must be, in standard errors, to go back. */
export const SURE = 2.33;
/** After fewer rounds than this a brain has hardly changed, and the check would take longer than the training. */
export const MIN_ROUNDS = 5;

/** How two brains did in the same fights. `before` and `now`: fights won when sparring, draws counting half, otherwise the average score. */
export interface Check { drill: Drill; fights: number; before: number; now: number; /** Whether the difference is more than luck. */ clear: boolean; /** The newest did clearly worse, so the older one is kept. */ back: boolean }

/** How many standard errors `now` is ahead of `then`. The first scores of both belong to the same fight, and so on. */
export function lead(now: number[], then: number[]): number {
  const d = now.map((x, i) => x - then[i]), n = d.length, mean = d.reduce((s, x) => s + x, 0) / n;
  const error = Math.sqrt(d.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1) / n);
  return mean === 0 ? 0 : mean / error;
}

/** How many opponents a drill has. */
export const opponents = (drill: Drill, sparring: number) => ({ move: 1, push: 2, spar: sparring })[drill];

/** What a fight counts for. When sparring only the result, not how fast it came, so that what players are told is what was judged. */
export const points = (drill: Drill, scores: number[]) => (drill === 'spar' ? scores.map(s => (s > 0 ? 1 : s < 0 ? 0 : .5)) : scores);

/** Compares two brains in the job the pool has now. `rivals`: how many opponents there are, so that each comes up equally often. */
export async function compare(pool: Pick<ScorePool, 'each'>, drill: Drill, rivals: number, before: Brain, now: Brain): Promise<Check> {
  // New fights every time, or a robot would in the end be chosen for doing well in just these. The evaluator picks the opponent by the seed's remainder.
  const base = Math.floor(Math.random() * 2 ** 30 / rivals) * rivals, old: number[] = [], fresh: number[] = [];
  const play = async () => {
    const seeds = Array.from({ length: FIRST_FIGHTS }, (_, i) => base + old.length + i);
    old.push(...points(drill, await pool.each(Float32Array.from(before.theta), seeds))); fresh.push(...points(drill, await pool.each(Float32Array.from(now.theta), seeds)));
  };
  await play();
  if (lead(fresh, old) < 0) await play();
  const sum = (x: number[]) => { const s = x.reduce((a, v) => a + v, 0); return drill === 'spar' ? s : +(s / x.length).toFixed(2); };
  const z = lead(fresh, old), was = sum(old), is = sum(fresh);
  // A difference too small to show is none.
  const clear = Math.abs(z) > SURE && is !== was;
  return { drill, fights: old.length, before: was, now: is, clear, back: clear && z < 0 };
}

/** The result in words, for players and agents alike. */
export function verdict(c: Check, kept: number, newest: number): string {
  const spar = c.drill === 'spar', now = spar ? `won ${c.now} of ${c.fights} test fights (draws count half)` : `scored ${c.now.toFixed(2)} on average in ${c.fights} tests`, before = `${spar ? c.before : c.before.toFixed(2)} before this training`;
  if (c.back) return `This training made it worse: it ${now}, against ${before}. So the brain from round ${kept} was kept, not the one from round ${newest}.`;
  return `It ${now}, against ${before}. ${c.clear ? 'That is clearly better.' : 'That is too close to call.'}`;
}
