import type { Database } from 'bun:sqlite';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Design } from '../src/core/design.ts';
import { type Check, verdict } from '../src/core/keep.ts';
import type { Began, Lesson, Plan } from '../src/core/lessons.ts';
import type { Fighter } from '../src/core/match.ts';
import { robotXml } from '../src/core/mjcf.ts';
import { type Brain, newBrain } from '../src/core/policy.ts';
import type { EsOptions } from '../src/core/training.ts';
import { brainProblem, importRobot, slug } from '../src/store/transfer.ts';
import type { Claim } from '../src/workers/runner.ts';
import { Problem } from '../kit/commands.ts';
import { LIMITS } from './limits.ts';
import { Refused } from './ranked.ts';

/** A robot in a player's garage, which their browsers and agents share. `id` is its source in the ranking. */
export interface Kept { id: string; name: string; design: Design; brain: Brain }
/** stopping: asked to stop, and still checking what it learned. */
type State = 'queued' | 'running' | 'stopping' | 'finished' | 'stopped' | 'failed';
interface Row { player_id: string; token: string; seen_at: number; id: string; robot: string; course: string; lesson: Lesson; of: number; round: number; saved: number; drill: string; score: number | null; average: number | null; seconds: number; state: State; error: string | null; result: string | null; runner: string | null; beat_at: number; stopped_at: number; finishes: number }
interface Course { plan: Plan; sparring: Fighter[]; options: Partial<EsOptions>; /** Where the drill that is under way began, for the check at the end. */ began?: Began }
/** A round can take a minute on a slow computer. After this long without news, another one may take over. */
const SILENT_MS = 180_000, /** How long a training that is asked to stop may take to finish up. */ STOP_MS = 180_000, TOKEN_MS = 86_400_000;

const newToken = () => randomBytes(32).toString('base64url'), ACTIVE = "state IN ('queued', 'running')";

/**
 * Makes the player's training code worthless, for when an agent that may know it is disconnected. Nobody can tell which
 * computer that agent uses, so whoever is training loses the job too. It waits, from its last checkpoint, for a new link.
 */
export function revokeTraining(db: Database, player: string) {
  db.query(`UPDATE trainings SET token = ?, runner = NULL, round = CASE WHEN ${ACTIVE} THEN saved ELSE round END, state = CASE WHEN ${ACTIVE} THEN 'queued' WHEN state = 'stopping' THEN 'stopped' ELSE state END WHERE player_id = ?`).run(newToken(), player);
}
/**
 * Brings a guest's training into an account, after the robots. The account has room for one: one still under way counts for
 * more than one that is over; otherwise the account's own stays. If the account kept its own copy of the robot, the training
 * stays behind with the guest's, because it would replace what the account's copy has learned.
 */
export function moveTraining(db: Database, from: string, to: string) {
  if (db.query('SELECT 1 FROM trainings t JOIN garage g ON g.player_id = t.player_id AND g.id = t.robot WHERE t.player_id = ?').get(from)) return;
  db.query(`DELETE FROM trainings WHERE player_id = ?1 AND NOT ${ACTIVE} AND EXISTS (SELECT 1 FROM trainings WHERE player_id = ?2 AND ${ACTIVE})`).run(to, from);
  db.query('UPDATE OR IGNORE trainings SET player_id = ? WHERE player_id = ?').run(to, from);
}

/** Agents always get a brain to work with. A design from another version of the game may not even have motors to count. */
function untrained(d: Design): Brain { try { return newBrain(robotXml(d, 'a').motors, 1); } catch { return newBrain([], 1); } }

/** A player's robots, and the training that their own computer does for their agents. */
export class Garage {
  constructor(private db: Database, private game: string) { this.clear(); }
  /**
   * Forgets what robots have learned if it no longer fits the game after an update, and trainings that involve one. The robots
   * stay, untrained: browsers would delete their copies too.
   */
  private clear() {
    const old = (b: unknown) => b !== null && brainProblem(b) !== null, reset = new Set<string>();
    this.db.transaction(() => {
      for (const r of this.db.query('SELECT player_id, id, brain FROM garage').all() as Record<string, string>[]) if (old(JSON.parse(r.brain))) {
        this.db.query("UPDATE garage SET brain = 'null', rev = ? WHERE player_id = ? AND id = ?").run(randomUUID(), r.player_id, r.id);
        reset.add(`${r.player_id} ${r.id}`);
      }
      for (const t of this.db.query('SELECT player_id, robot, course FROM trainings').all() as Record<string, string>[]) {
        if (reset.has(`${t.player_id} ${t.robot}`) || !this.db.query('SELECT 1 FROM garage WHERE player_id = ? AND id = ?').get(t.player_id, t.robot) || (JSON.parse(t.course) as Course).sparring.some(f => old(f.brain)) || old((JSON.parse(t.course) as Course).began?.brain ?? null)) this.db.query('DELETE FROM trainings WHERE player_id = ?').run(t.player_id);
      }
    })();
  }

  // ---- robots
  all(player: string): Kept[] { return (this.db.query('SELECT id, name, design, brain FROM garage WHERE player_id = ? ORDER BY created_at, rowid').all(player) as Record<string, string>[]).map(r => ({ id: r.id, name: r.name, design: JSON.parse(r.design) as Design, brain: JSON.parse(r.brain) as Brain | null })).map(r => ({ ...r, brain: r.brain ?? untrained(r.design) })); }
  /** By id or name. Null if there is none. */
  find(player: string, ref: string): Kept | null {
    const all = this.all(player), hits = all.filter(r => r.id === ref), named = hits.length ? hits : all.filter(r => slug(r.name) === slug(ref));
    if (named.length > 1) throw new Problem(`"${ref}" could be any of these: ${named.map(r => `${r.name} (${r.id})`).join(', ')}. Use the id.`);
    return named[0] ?? null;
  }
  get(player: string, ref: string): Kept {
    const r = this.find(player, ref);
    if (!r) throw new Problem(`There is no "${ref}" in your garage. You have: ${this.all(player).map(x => x.name).join(', ') || 'nothing yet'}.`);
    return r;
  }
  put(player: string, r: Omit<Kept, 'id'> & { id?: string }): Kept { const { id } = this.write(player, r); return { ...r, id }; }
  private write(player: string, r: { id?: string; name: string; design: Design; brain: Brain | null }): { id: string; rev: string } {
    const id = r.id ?? randomUUID(), rev = randomUUID();
    this.db.transaction(() => {
      if (!this.db.query('SELECT 1 FROM garage WHERE player_id = ? AND id = ?').get(player, id) && this.all(player).length >= LIMITS.garage) throw new Problem(`Your garage holds ${LIMITS.garage} robots. Delete one first.`);
      this.db.query(`INSERT INTO garage (player_id, id, name, design, brain, created_at, rev) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
        ON CONFLICT (player_id, id) DO UPDATE SET name = ?3, design = ?4, brain = ?5, rev = ?7`).run(player, id, r.name, JSON.stringify(r.design), JSON.stringify(r.brain), Date.now(), rev);
    })();
    return { id, rev };
  }
  remove(player: string, id: string) { this.db.query('DELETE FROM garage WHERE player_id = ? AND id = ?').run(player, id); }

  // ---- for the player's browsers, which keep a copy of the garage
  list(player: string) { return this.db.query('SELECT id, rev FROM garage WHERE player_id = ? ORDER BY created_at, rowid').all(player) as { id: string; rev: string }[]; }
  /** A robot as the website keeps it, where one that has learned nothing has no brain. */
  copy(player: string, id: string) {
    const r = this.db.query('SELECT name, design, brain, rev, created_at FROM garage WHERE player_id = ? AND id = ?').get(player, id) as { name: string; design: string; brain: string; rev: string; created_at: number } | null;
    if (!r) throw new Refused(404, 'This robot no longer exists.');
    const b = JSON.parse(r.brain) as Brain | null;
    return { name: r.name, design: JSON.parse(r.design) as Design, brain: b && (b.generations || b.version || b.net) ? b : null, rev: r.rev, createdAt: r.created_at };
  }
  /** Saves a browser's copy. `base`: the rev it was made from, null for a new robot. Refuses if the robot has changed since. */
  save(player: string, id: string, base: unknown, file: string): { rev: string } {
    let r: ReturnType<typeof importRobot>;
    try { r = importRobot(file); } catch (e) { throw new Refused(400, (e as Error).message); }
    return this.db.transaction(() => {
      const { rev = null } = this.db.query('SELECT rev FROM garage WHERE player_id = ? AND id = ?').get(player, id) as { rev: string } | null ?? {}, now = rev === null ? null : this.copy(player, id);
      if (rev !== base) throw new Refused(409, 'This robot has been changed elsewhere, by your agent or in another window.');
      // A new name does not get in the way of a training.
      if (now && JSON.stringify([now.design, now.brain]) === JSON.stringify([r.design, r.brain])) return { rev: this.write(player, { ...this.get(player, id), name: r.name }).rev };
      this.unlocked(player, id);
      return { rev: this.write(player, { ...r, id }).rev };
    })();
  }
  /** Deletes the version `base`, and no other. One that is already gone is fine. */
  discard(player: string, id: string, base: unknown) {
    this.db.transaction(() => {
      const now = this.db.query('SELECT rev FROM garage WHERE player_id = ? AND id = ?').get(player, id) as { rev: string } | null;
      if (now && now.rev !== base) throw new Refused(409, 'This robot has been changed elsewhere, by your agent or in another window.');
      this.unlocked(player, id); this.remove(player, id);
    })();
  }
  /** Whether a browser that has these versions, by id, has everything. */
  covered(player: string, safe: Record<string, unknown>) { return this.list(player).every(r => Object.hasOwn(safe, r.id) && safe[r.id] === r.rev); }
  private unlocked(player: string, id: string) { if (this.busy(player) === id) throw new Refused(423, 'Your agent is training this robot. Wait until that is finished, or stop it in the garage.'); }
  /** The training under way. */
  now(player: string): { id: string; robot: string; round: number; of: number; stopping?: true } | null { const r = this.row(player); return r && this.busy(player) ? { id: r.id, robot: r.robot, round: r.round, of: r.of, ...(r.state === 'stopping' && { stopping: true as const }) } : null; }

  // ---- training
  private row(player: string): Row | null {
    const r = this.db.query('SELECT * FROM trainings WHERE player_id = ?').get(player) as Row | null;
    // Whoever was to finish up never did.
    return r?.state === 'stopping' && Date.now() - r.stopped_at > STOP_MS ? { ...r, state: 'stopped' } : r;
  }
  /** The robot that is being trained, or waits for it. */
  busy(player: string): string | null { const r = this.row(player); return r && (r.state === 'queued' || r.state === 'running' || r.state === 'stopping') ? r.robot : null; }
  start(player: string, robot: Kept, lesson: Lesson, course: Course) {
    if (this.busy(player)) throw new Problem('A training is already under way. Wait for it, or stop it first.');
    // The same code goes on working while somebody uses it, so an open page picks up the next training too.
    const old = this.row(player), now = Date.now(), token = old && now - old.seen_at < TOKEN_MS ? old.token : newToken();
    this.db.query(`INSERT OR REPLACE INTO trainings (player_id, token, seen_at, id, robot, course, lesson, "of", drill, state, beat_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0)`)
      .run(player, token, now, randomUUID(), robot.id, JSON.stringify(course), lesson, course.plan.reduce((s, p) => s + p[1], 0), course.plan[0][0]);
  }
  status(player: string) {
    const r = this.row(player), now = Date.now();
    if (!r) return null;
    const waiting = r.state === 'queued' || (r.state === 'running' && now - r.beat_at > SILENT_MS);
    if (waiting) {
      // The agent is about to pass the code on, so it must be good for a while. One that has expired is replaced.
      if (now - r.seen_at >= TOKEN_MS) r.token = newToken();
      this.db.query('UPDATE trainings SET token = ?, seen_at = ? WHERE player_id = ?').run(r.token, now, player);
    }
    return { token: r.token, waiting, robot: this.find(player, r.robot)?.name ?? null, state: r.state, lesson: r.lesson, drill: r.drill, round: r.round, saved: r.saved, of: r.of, score: r.score, average: r.average, seconds: r.seconds, error: r.error, result: r.result };
  }
  /** Whoever trains gets to check what to keep. With `force`, or if nobody is at it who can do that, the training ends at once with what was saved. */
  stop(player: string, force = false) {
    if (!this.busy(player)) throw new Problem('Nothing is training.');
    const r = this.row(player)!, now = Date.now();
    if (r.state === 'stopping' && !force) return;
    this.db.query('UPDATE trainings SET state = ?, stopped_at = ? WHERE player_id = ?').run(!force && r.state === 'running' && r.finishes && now - r.beat_at <= SILENT_MS ? 'stopping' : 'stopped', now, player);
  }

  /** The player behind a training code. All it can do is train what their agent asked for. */
  worker(token: string): string | null {
    const r = this.db.query('SELECT player_id FROM trainings WHERE token = ? AND seen_at > ?').get(token, Date.now() - TOKEN_MS) as { player_id: string } | null;
    if (r) this.db.query('UPDATE trainings SET seen_at = ? WHERE player_id = ?').run(Date.now(), r.player_id);
    return r?.player_id ?? null;
  }
  /** `game`: what the runner was made for, if it knows. One for another game gets no job, and learns why from the answer. */
  claim(player: string, runner: string, game?: unknown, finishes = false): Claim {
    const r = this.row(player), now = Date.now(), none = (busy = false) => ({ job: null, busy, game: this.game });
    if (game !== undefined && game !== this.game) return none();
    if (!r || (r.state !== 'queued' && r.state !== 'running')) return none();
    if (r.state === 'running' && r.runner !== runner && now - r.beat_at < SILENT_MS) return none(true);
    const robot = this.find(player, r.robot);
    if (!robot) return none();
    this.db.query("UPDATE trainings SET state = 'running', runner = ?, beat_at = ?, round = saved, finishes = ? WHERE player_id = ?").run(runner, now, +finishes, player);
    return { job: { id: r.id, robot: robot.name, of: r.of, done: r.saved, design: robot.design, brain: robot.brain, ...JSON.parse(r.course) as Course }, game: this.game };
  }
  /** News from whoever does the training. `go` is false if it was refused, because the training is over or another computer took over. `stop`: finish up, check and send what to keep. */
  report(player: string, id: string, v: Record<string, unknown>): { go: boolean; stop?: true } {
    const r = this.row(player);
    if (!r || r.id !== id || (r.state !== 'running' && r.state !== 'stopping') || r.runner !== v.runner) return { go: false };
    const num = (x: unknown, max = 1e9) => (typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= max ? x : null), whole = (x: unknown, max: number) => (Number.isInteger(x) && num(x, max) !== null && (x as number) >= 0 ? x as number : null);
    const round = whole(v.round, r.of) ?? r.round, stopping = r.state === 'stopping';
    const state: State = v.state === 'failed' ? 'failed' : v.state === 'finished' || v.state === 'queued' ? (stopping ? 'stopped' : v.state) : r.state;
    let saved = r.saved, result = r.result;
    const kept = whole(v.kept, round);
    if (v.brain !== undefined) {
      const robot = this.get(player, r.robot), b = v.brain as Brain, bad = brainProblem(b);
      if (bad || JSON.stringify(b.motors) !== JSON.stringify(robot.brain.motors) || JSON.stringify(b.net) !== JSON.stringify(robot.brain.net)) throw new Problem(bad ?? 'This brain belongs to another robot.');
      // Only the known fields, as everywhere.
      const brain = { motors: b.motors, theta: b.theta, version: b.version, generations: b.generations, ...(robot.brain.net && { net: robot.brain.net }) };
      // The first news of a drill: the garage still has the brain it began with. Sent along, it would make the request twice as big.
      const began = v.began === r.saved ? { brain: robot.brain, round: r.saved } : null;
      // Together, so that whoever takes over never finds one without the other.
      this.db.transaction(() => {
        this.put(player, { ...robot, brain });
        if (began) this.db.query('UPDATE trainings SET course = ? WHERE player_id = ?').run(JSON.stringify({ ...JSON.parse(r.course) as Course, began }), player);
        this.db.query('UPDATE trainings SET saved = ? WHERE player_id = ?').run(kept ?? round, player);
      })();
      saved = kept ?? round;
    }
    // Put into words here, so that only numbers come from outside.
    const c = v.check as Record<keyof Check, unknown> | null | undefined, n = [c?.fights, c?.before, c?.now].map(x => num(x));
    if (v.state === 'finished' && c && kept !== null && n.every(x => x !== null)) result = verdict({ drill: c.drill === 'spar' ? 'spar' : 'move', fights: n[0]!, before: n[1]!, now: n[2]!, clear: c.clear === true, back: c.back === true }, kept, round);
    this.db.query('UPDATE trainings SET round = ?, saved = ?, drill = ?, score = ?, average = ?, seconds = ?, state = ?, error = ?, result = ?, beat_at = ? WHERE player_id = ?')
      .run(v.state === 'queued' ? saved : round, saved, ['move', 'push', 'spar'].includes(v.drill as string) ? v.drill as string : r.drill, num(v.score) ?? r.score, num(v.average) ?? r.average, whole(v.seconds, 1e9) ?? r.seconds, state, state === 'failed' ? String(v.error ?? '').slice(0, 200) : null, result, Date.now(), player);
    return { go: true, ...(stopping && { stop: true as const }) };
  }
}
