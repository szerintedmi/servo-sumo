import type { Design } from './design.ts';
import { type Check, compare, MIN_ROUNDS, opponents } from './keep.ts';
import type { Fighter } from './match.ts';
import type { Brain } from './policy.ts';
import { AUTO_BASICS, Average, type Drill, DRILL_ES, type EsOptions, type ScorePool, Trainer } from './training.ts';

export type Lesson = 'auto' | Drill;
export type Plan = [Drill, number][];
export const lessonPlan = (lesson: Lesson, rounds: number): Plan => (lesson === 'auto' ? [['move', AUTO_BASICS], ['push', AUTO_BASICS], ['spar', rounds]] : [[lesson, rounds]]);
/** What is left of a plan after its first `done` rounds. */
export function planLeft(plan: Plan, done: number): Plan {
  return plan.flatMap(([drill, n]): Plan => { const skip = Math.min(n, done); done -= skip; return n > skip ? [[drill, n - skip]] : []; });
}

export interface Course { design: Design; brain: Brain; plan: Plan; sparring: Fighter[]; options?: Partial<EsOptions>; /** Rounds of the plan that an earlier run already did. */ done?: number; /** Where the drill it was in began, if it had saved anything of that. */ began?: Began }
/** The brain that a drill began with, and the round. What the drill made of it is compared with this in the end. */
export interface Began { brain: Brain; round: number }
/** `round` counts through the whole plan. `average` starts over with each drill. */
export interface Lap { drill: Drill; round: number; score: number; average: number }
export interface Teacher {
  /** Ends the training after the round it is in. */
  stopped(): boolean;
  /** Ends it for good, when nothing can be saved any more. */
  gone?(): boolean;
  lap(l: Lap): void | Promise<void>;
  /** Saves the newest brain, and what a run that takes over needs: every `every` rounds, after each drill, and when training ends early. */
  keep(brain: Brain, round: number, began: Began): void | Promise<void>;
  /** The last drill was checked. If it did harm, `brain` is the one from before it, to be kept instead, and `kept` its round. */
  checked?(c: Check, brain: Brain, kept: number): void | Promise<void>;
  every?: number;
}

/** Trains a robot through a plan. Throws what went wrong, after keeping what was learned. Being stopped is no error. */
export async function teach(pool: ScorePool, c: Course, on: Teacher): Promise<void> {
  let work = c.brain, t: Trainer | null = null, kept = 0, round = 0;
  let last: { drill: Drill; began: Began } | null = null;
  const set = (drill: Drill) => pool.setJob({ design: c.design, motorIds: work.motors, net: work.net, drill, sparring: drill === 'spar' ? c.sparring : [] });
  const keep = async () => { if (t && t.generation > kept) { const n = t.generation, b = t.brain(); await on.keep(b, round, last!.began); work = b; kept = n; } };
  try {
    for (const [drill, all] of c.plan) {
      if (on.stopped()) break;
      const skip = Math.min(all, Math.max(0, (c.done ?? 0) - round)), n = all - skip, start = round;
      round += skip;
      // Done before, but perhaps not checked yet.
      if (!n) { last = c.began?.round === start ? { drill, began: c.began } : null; continue; }
      await set(drill);
      last = { drill, began: skip && c.began?.round === start ? c.began : { brain: work, round } };
      t = new Trainer(pool, work, Math.floor(Math.random() * 2 ** 31), { ...DRILL_ES[drill], ...c.options, ...(drill === 'spar' && { rivals: c.sparring.length }) });
      kept = 0;
      const average = new Average();
      while (!on.stopped() && t.generation < n) {
        const { score } = await t.step();
        round++;
        await on.lap({ drill, round, score: +score.toFixed(2), average: +average.add(score).value.toFixed(2) });
        if (t.generation % (on.every ?? 10) === 0) await keep();
      }
      await keep(); t = null;
    }
  } catch (e) {
    let unsaved: unknown = null;
    try { await keep(); } catch (k) { unsaved = k; }
    // Being cut off makes an error of its own, which is no news. Otherwise the first one says more.
    if (!on.gone?.()) throw e;
    if (unsaved) throw unsaved;
    return;
  }
  // Only the last drill: those before it were there to prepare for it.
  if (!last || round - last.began.round < MIN_ROUNDS || on.gone?.()) return;
  const { drill, began } = last;
  let check: Check;
  try {
    // A run that took over after the last round has set no job yet.
    if (!t && round === (c.done ?? 0)) await set(drill);
    check = await compare(pool, drill, opponents(drill, c.sparring.length), began.brain, work);
  } catch (e) { if (on.gone?.()) return; throw e; }
  // Going back must not fail unnoticed, also when training was stopped.
  if (!on.gone?.()) await on.checked?.(check, check.back ? began.brain : work, check.back ? began.round : round);
}
