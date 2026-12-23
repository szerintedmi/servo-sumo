import { type Brain, type Net, STANDARD_NET } from './policy.ts';

// Kept out of policy.ts, which decides how fights go: any change there makes old replays unplayable and all ratings start over.

/** Brain sizes with a name. Any other shape is a custom one. */
export const BRAINS = { standard: STANDARD_NET, big: { hidden: [32, 32], activation: 'tanh', memory: 0 } } satisfies Record<string, Readonly<Net>>;
export type Preset = keyof typeof BRAINS;
export type BrainKind = Preset | 'custom';
/** Training rounds a bigger brain should get, for the hints. */
export const BIG_ROUNDS = 2000;

/** Whether it has learned anything. Brains from elsewhere may count no rounds, but then have a version. */
export const trained = (b?: Pick<Brain, 'generations' | 'version'> | null): boolean => !!b && (b.generations > 0 || b.version > 0);
export const sameNet = (a: Readonly<Net> = STANDARD_NET, b: Readonly<Net> = STANDARD_NET) =>
  a.activation === b.activation && a.memory === b.memory && a.hidden.length === b.hidden.length && a.hidden.every((u, i) => u === b.hidden[i]);
/** What a brain is called. Brains without a `net` have the standard one. */
export const brainKind = (net?: Readonly<Net> | null): BrainKind => (Object.keys(BRAINS) as Preset[]).find(k => sameNet(net ?? undefined, BRAINS[k])) ?? 'custom';
/** A shape as brains carry it: only its own fields, and nothing at all for the standard one. */
export const storedNet = (net?: Readonly<Net>): Net | undefined => (sameNet(net) ? undefined : { hidden: [...net!.hidden], activation: net!.activation, memory: net!.memory });
