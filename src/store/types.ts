import type { Design } from '../core/design.ts';
import type { Fighter } from '../core/match.ts';
import type { Brain } from '../core/policy.ts';
import type { Rules } from '../core/rules.ts';

export interface Rating { elo: number; wins: number; losses: number; draws: number; matches: number }

export interface RobotRecord extends Rating {
  id: string;
  name: string;
  owner: 'me' | 'house';
  design: Design;
  /** null until the robot has been trained. */
  brain: Brain | null;
  createdAt: number;
  updatedAt: number;
  blurb?: string;
  /** Set when stored training no longer fits this version of the game; `brain` is then null. */
  outdated?: boolean;
}

export interface MatchSide { id: string; name: string; eloBefore: number; eloAfter: number }
export interface MatchRecord {
  id: string;
  at: number;
  seed: number;
  ranked: boolean;
  sides: [MatchSide, MatchSide];
  winner: 0 | 1 | null;
  reason: 'ring-out' | 'time' | 'glitch';
  time: number;
  /** Whether the fight can still be watched. Filled in when reading. */
  replayable?: boolean;
}
/** The fighters exactly as they were, and the rules they fought under, so later training can't change the replay. */
export interface ReplayData { fighters: [Fighter, Fighter]; rules: Rules }
export type MatchInput = Pick<MatchRecord, 'id' | 'seed' | 'ranked' | 'winner' | 'reason' | 'time'> & ReplayData & { robots: [string, string] };
export type RobotPatch = Partial<Pick<RobotRecord, 'name' | 'design' | 'brain'>>;

/** Everything the interface needs from storage. A server can implement this later without touching the screens. */
export interface RobotStore {
  robots(): Promise<RobotRecord[]>;
  robot(id: string): Promise<RobotRecord | null>;
  create(r: Pick<RobotRecord, 'name' | 'design' | 'brain'>): Promise<RobotRecord>;
  /** Changes only the given fields, so a slow save can't undo a rating that changed meanwhile. */
  update(id: string, patch: RobotPatch): Promise<RobotRecord>;
  remove(id: string): Promise<void>;
  /** Newest first. */
  matches(limit?: number): Promise<MatchRecord[]>;
  /** One stored fight with what is needed to show it again, or null if that was never kept or has been cleared. */
  replay(id: string): Promise<{ match: MatchRecord; data: ReplayData } | null>;
  /** Stores a result and both ratings together. Recording the same match id twice changes nothing. */
  recordMatch(m: MatchInput): Promise<MatchRecord>;
}
