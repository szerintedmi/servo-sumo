/** Every number that defines the game. `bun run tournament` accepts overrides, so rule changes can be measured. */
export interface Rules {
  ringRadius: number;
  /** Seconds until a match is decided without a ring-out. */
  timeLimit: number;
  /** What happens at the time limit. 'centre': whoever is nearer the centre wins, unless within `centreMargin`. */
  onTimeout: 'draw' | 'centre';
  centreMargin: number;
  /** From `shrinkStart` seconds on, the ring's legal radius shrinks linearly to `shrinkTo` at the time limit. */
  shrinkStart: number | null;
  shrinkTo: number;
  /** Newtons a hit must exceed to wear a part down. null: nothing ever breaks. */
  breakForce: number | null;
  /** Times the core's toughness in PARTS, to try out other values: a body worn down completely loses. null: bodies take no damage. */
  bodyTough: number | null;
  /** The share of its strength every motor has lost by the time the body is worn down. */
  bodyLoss: number;
  budget: number;
  maxMass: number;
  maxMotors: number;
  maxParts: number;
}

/** The brief's rule: anything goes, whoever leaves the ring loses. The time limit only stops endless stalemates. */
export const SIMPLE_RULES: Rules = {
  ringRadius: 0.9, timeLimit: 30, onTimeout: 'draw', centreMargin: 0.05, shrinkStart: null, shrinkTo: 0.9, breakForce: null, bodyTough: null, bodyLoss: .2,
  budget: 120, maxMass: 5, maxMotors: 12, maxParts: 20,
};

/** The simple rule plus a shrinking ring, which cut draws from 13% to under 1% in test tournaments (docs/balance.md). */
export const RULES: Rules = { ...SIMPLE_RULES, timeLimit: 20, shrinkStart: 8, shrinkTo: 0.3, onTimeout: 'centre', breakForce: 40, bodyTough: 1 };

export const DT = 0.005;
/** Physics steps per control step: brains act at 50 Hz. */
export const CONTROL_STEPS = 4;
export const CONTROL_DT = DT * CONTROL_STEPS;
export const RING_HEIGHT = 0.15;
