import { Arena, type Outcome } from './arena.ts';
import type { Design } from './design.ts';
import type { Mujoco } from './physics.ts';
import { adaptBrain, type Brain, Policy } from './policy.ts';
import { RULES, type Rules } from './rules.ts';

export interface Fighter { design: Design; brain: Brain }

/** A fight that can be stepped by a renderer or run to the end. Same fighters + same seed = same fight. */
export class Match {
  readonly arena: Arena;
  readonly policies: [Policy, Policy];
  constructor(mj: Mujoco, a: Fighter, b: Fighter, seed: number, rules: Rules = RULES) {
    this.arena = new Arena(mj, a.design, { kind: 'robot', design: b.design }, rules);
    const p = (f: Fighter, i: 0 | 1) => new Policy(this.arena.motors[i].length, adaptBrain(f.brain, this.arena.motors[i], 1).theta, f.brain.net);
    this.policies = [p(a, 0), p(b, 1)];
    this.reset(seed);
  }
  reset(seed: number) { this.arena.reset(seed); this.policies.forEach(p => p.reset()); }
  step() { this.arena.step(this.policies[0], this.policies[1]); }
  run(): Outcome { while (!this.arena.outcome) this.step(); return this.arena.outcome; }
  dispose() { this.arena.dispose(); }
}
