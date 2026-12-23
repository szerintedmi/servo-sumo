import type { Design } from '../core/design.ts';
import type { Fighter } from '../core/match.ts';
import type { Brain } from '../core/policy.ts';
import type { Rules } from '../core/rules.ts';

export interface RobotRecord {
  id: string;
  name: string;
  owner: 'me' | 'house' | 'other';
  design: Design;
  /** null until the robot has been trained. */
  brain: Brain | null;
  createdAt: number;
  updatedAt: number;
  blurb?: string;
  /** Set when stored training no longer fits this version of the game; `brain` is then null. */
  outdated?: boolean;
  /** Set when the design itself is from another version of the game. It can only be exported or deleted. */
  unusable?: boolean;
}

export interface MatchSide { id: string; name: string; eloBefore: number; eloAfter: number }
export interface MatchRecord {
  id: string;
  at: number;
  seed: number;
  sides: [MatchSide, MatchSide];
  winner: 0 | 1 | null;
  reason: 'ring-out' | 'destroyed' | 'time' | 'glitch';
  time: number;
  /** Whether the fight can still be watched. */
  replayable: boolean;
}
/** The fighters exactly as they were, and the rules they fought under, so later training can't change the replay. */
export interface ReplayData { fighters: [Fighter, Fighter]; rules: Rules }
export type RobotPatch = Partial<Pick<RobotRecord, 'name' | 'design' | 'brain'>>;

/** The player's garage, and the house robots. Fights and ratings live on the server: see `ui/online.ts`. */
export interface RobotStore {
  robots(): Promise<RobotRecord[]>;
  robot(id: string): Promise<RobotRecord | null>;
  create(r: Pick<RobotRecord, 'name' | 'design' | 'brain'>): Promise<RobotRecord>;
  /** Changes only the given fields. */
  update(id: string, patch: RobotPatch): Promise<RobotRecord>;
  remove(id: string): Promise<void>;
}
