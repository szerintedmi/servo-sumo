import type { Design } from './design.ts';
import type { Fighter } from './match.ts';
import type { Brain } from './policy.ts';
import { AUTO_BASICS, type Drill, DRILL_ES, type EsOptions, type ScorePool, Trainer } from './training.ts';

export type Lesson = 'auto' | Drill;
export type Plan = [Drill, number][];
export const lessonPlan = (lesson: Lesson, rounds: number): Plan => (lesson === 'auto' ? [['move', AUTO_BASICS], ['push', AUTO_BASICS], ['spar', rounds]] : [[lesson, rounds]]);
/** What is left of a plan after its first `done` rounds. */
export function planLeft(plan: Plan, done: number): Plan {
  return plan.flatMap(([drill, n]): Plan => { const skip = Math.min(n, done); done -= skip; return n > skip ? [[drill, n - skip]] : []; });
}

export interface Course { design: Design; brain: Brain; plan: Plan; sparring: Fighter[]; options?: Partial<EsOptions>; /** Rounds of the plan that an earlier run already did. */ done?: number }
/** `round` counts through the whole plan. `average` starts over with each drill. */
export interface Lap { drill: Drill; round: number; score: number; average: number }
export interface Teacher {
  stopped(): boolean;
  lap(l: Lap): void | Promise<void>;
  /** Saves what was learned: every `every` rounds, after each drill, and when training ends early. */
  keep(brain: Brain, round: number): void | Promise<void>;
  every?: number;
}

/** Trains a robot through a plan. Throws what went wrong, after keeping what was learned. Being stopped is no error. */
export async function teach(pool: ScorePool, c: Course, on: Teacher): Promise<void> {
  let work = c.brain, t: Trainer | null = null, kept = 0, round = 0;
  const keep = async () => { if (t && t.generation > kept) { const n = t.generation, b = t.result(); await on.keep(b, round); work = b; kept = n; } };
  try {
    for (const [drill, all] of c.plan) {
      if (on.stopped()) break;
      const skip = Math.min(all, Math.max(0, (c.done ?? 0) - round)), n = all - skip;
      round += skip;
      if (!n) continue;
      await pool.setJob({ design: c.design, motorIds: work.motors, net: work.net, drill, sparring: drill === 'spar' ? c.sparring : [] });
      t = new Trainer(pool, work, Math.floor(Math.random() * 2 ** 31), { ...DRILL_ES[drill], ...c.options, ...(drill === 'spar' && { rivals: c.sparring.length }) });
      kept = 0;
      let average: number | null = null;
      while (!on.stopped() && t.generation < n) {
        const { score } = await t.step();
        average = average === null ? score : .85 * average + .15 * score;
        round++;
        await on.lap({ drill, round, score: +score.toFixed(2), average: +average.toFixed(2) });
        if (t.generation % (on.every ?? 10) === 0) await keep();
      }
      await keep(); t = null;
    }
  } catch (e) {
    let unsaved: unknown = null;
    try { await keep(); } catch (k) { unsaved = k; }
    // Being stopped makes an error of its own, which is no news. Otherwise the first one says more.
    if (!on.stopped()) throw e;
    if (unsaved) throw unsaved;
  }
}
