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
  /** The player's agent is training it, so only its name can change. */
  training?: { id: string; round: number; of: number; /** Asked to stop, it is checking what it learned. */ stopping?: true };
  /** Whose garage it is in. None: it was made before there was a player. */
  player?: string | null;
  /** Why the server does not have its latest state, if it refused it. */
  held?: string;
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

/** The robot was changed or deleted by an agent or in another window meanwhile, or is being trained by an agent. Nothing was saved. `owner`: whose garage it is in. */
export class Elsewhere extends Error { owner: string | null; constructor(message: string, owner: string | null) { super(message); this.owner = owner; } }

/** The player's garage, and the built-in robots. Fights and ratings live on the server: see `ui/online.ts`. */
export interface RobotStore {
  robots(): Promise<RobotRecord[]>;
  robot(id: string): Promise<RobotRecord | null>;
  /** `owner`: whose garage it is meant for, null for nobody's yet. Refuses if someone else is playing by now. */
  /** `id`: to bring in a robot that already has one, such as an entry on the leaderboard made elsewhere. */
  create(r: Pick<RobotRecord, 'name' | 'design' | 'brain'> & { id?: string }, owner?: string | null): Promise<RobotRecord>;
  /** Changes only the given fields. `was`: what the change was made from. Throws `Elsewhere` if the robot is no longer like that. */
  update(id: string, patch: RobotPatch, was?: Pick<RobotRecord, 'design' | 'brain' | 'player'>): Promise<RobotRecord>;
  /** `was`: what the player saw when they chose to delete it. Throws `Elsewhere` if it is no longer like that. */
  remove(id: string, was: Pick<RobotRecord, 'name' | 'design' | 'brain' | 'player'>): Promise<void>;
  /** Stops an agent's training, but not a later one of the same robot. `now`: without waiting for the check of what it learned. */
  stop(id: string, training: string, now?: boolean): Promise<void>;
  /** The player signed out. Their robots wait here, out of sight, until they are back. */
  leave(): Promise<void>;
  /**
   * Deletes the account with `forget`, after making sure that this browser has the whole garage, which then belongs to it alone.
   * `forget` gets the versions that are safe here, by id, so that the server can refuse if it has others by now.
   */
  release(forget: (safe: Record<string, string>) => Promise<unknown>): Promise<void>;
}
