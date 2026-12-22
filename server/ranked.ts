import type { Database } from 'bun:sqlite';
import { randomInt, randomUUID } from 'node:crypto';
import type { Outcome } from '../src/core/arena.ts';
import { type Design, validateDesign } from '../src/core/design.ts';
import { START_ELO, updateElo } from '../src/core/elo.ts';
import { HOUSE } from '../src/core/house.ts';
import type { Fighter } from '../src/core/match.ts';
import { robotXml } from '../src/core/mjcf.ts';
import { adaptBrain, type Brain } from '../src/core/policy.ts';
import { RULES } from '../src/core/rules.ts';
import { brainProblem, importRobot } from '../src/store/transfer.ts';
import { LIMITS } from './limits.ts';
import { Busy, type Physics } from './physics.ts';

/** The request is at fault; the message is for the player. */
export class Refused extends Error { constructor(public status: number, message: string) { super(message); } }

const DAY = 86_400_000;

interface Row { id: string; player_id: string | null; name: string; version_id: string; elo: number; wins: number; losses: number; draws: number; matches: number; ready: number; retired: number }
/** A checked robot on its way into a ranked fight. `same`: just as it already is on the leaderboard. */
interface Challenger { source: string; name: string; f: Fighter; same: boolean }
interface FightRow { id: string; at: number; game: string; seed: number; a_robot: string; a_version: string; a_name: string; a_before: number; a_after: number; b_robot: string; b_version: string; b_name: string; b_before: number; b_after: number; winner: 0 | 1 | null; reason: Outcome['reason']; time: number; /** Both fighters are still stored. */ kept: number }

export class Ranked {
  /** Players with a fight under way, and which of their robots they took off the leaderboard meanwhile. */
  private fighting = new Map<string, Set<string>>();
  constructor(private db: Database, private physics: Pick<Physics, 'fight' | 'weigh'>, readonly game: string) {}

  /** Puts the house robots in place, and checks every robot again if the game has changed. */
  async open(house: Record<string, { brain?: unknown; elo?: unknown }>) {
    for (const h of HOUSE) {
      const f = house[h.id], b = f?.brain, old = this.db.query('SELECT version_id FROM robots WHERE id = ?').get(h.id) as { version_id: string } | null;
      if (!b || brainProblem(b)) { this.db.query('UPDATE robots SET ready = 0 WHERE id = ?').run(h.id); continue; }
      const brain = adaptBrain(b as Brain, robotXml(h.design, 'a').motors, 1), had = old && this.version(old.version_id);
      if (had && JSON.stringify(had) === JSON.stringify({ design: h.design, brain })) continue;
      this.store(h.id, null, h.name, { design: h.design, brain }, typeof f.elo === 'number' && Number.isFinite(f.elo) ? f.elo : START_ELO);
    }
    this.db.query(`UPDATE robots SET retired = 1 WHERE player_id IS NULL AND id NOT IN (${HOUSE.map(() => '?').join()})`).run(...HOUSE.map(h => h.id));
    const stale = this.db.query('SELECT r.id, v.id AS version, v.design, v.brain FROM robots r JOIN versions v ON v.id = r.version_id WHERE v.game != ? AND r.retired = 0').all(this.game) as { id: string; version: string; design: string; brain: string }[];
    for (const r of stale) {
      const ok = !(await this.problem(JSON.parse(r.design), JSON.parse(r.brain)));
      // A player's robot that no longer passes leaves the leaderboard, so it doesn't take up one of their places.
      this.db.query('UPDATE robots SET ready = ?1, retired = CASE WHEN player_id IS NULL THEN retired ELSE 1 - ?1 END WHERE id = ?2').run(+ok, r.id);
      if (ok) this.db.query('UPDATE versions SET game = ? WHERE id = ?').run(this.game, r.version);
    }
  }

  private async problem(design: Design, brain: Brain): Promise<string | null> {
    try {
      const bad = validateDesign(design)[0] ?? brainProblem(brain);
      if (bad) return bad;
      const motors = robotXml(design, 'a').motors;
      if (brain.motors.length !== motors.length || motors.some((m, i) => m.id !== brain.motors[i])) return 'Its training does not match its motors.';
      const mass = await this.physics.weigh(design);
      return mass > RULES.maxMass ? `It weighs ${mass.toFixed(2)} kg, the limit is ${RULES.maxMass} kg.` : null;
    } catch (e) {
      if (e instanceof Busy) throw e;
      console.error('robot check failed', e); return 'The physics engine rejected this robot.';
    }
  }
  private version(id: string): Fighter | null {
    const v = this.db.query('SELECT design, brain FROM versions WHERE id = ?').get(id) as { design: string; brain: string } | null;
    return v && { design: JSON.parse(v.design), brain: JSON.parse(v.brain) };
  }
  /** Adds a version, and the robot if it is new. Its rating stays: training is how a robot climbs. */
  private store(id: string, player: string | null, name: string, f: Fighter, elo: number, source: string | null = null) {
    const v = randomUUID(), now = Date.now();
    this.db.transaction(() => {
      this.db.query(`INSERT INTO robots (id, player_id, name, version_id, elo, created_at, updated_at, source) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7)
        ON CONFLICT (id) DO UPDATE SET name = ?3, version_id = ?4, ready = 1, retired = 0, updated_at = ?6`).run(id, player, name, v, elo, now, source);
      this.db.query('INSERT INTO versions (id, robot_id, design, brain, game, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(v, id, JSON.stringify(f.design), JSON.stringify(f.brain), this.game, now);
    })();
  }
  /** The player's entry for one garage robot. */
  private entry(player: string, source: string) { return this.db.query('SELECT * FROM robots WHERE player_id = ? AND source = ?').get(player, source) as Row | null; }

  /** Reads and checks a garage robot before a fight. Stores nothing. `file` is what the garage exports. */
  private async check(player: string, source: string, file: string): Promise<Challenger> {
    let r: ReturnType<typeof importRobot>;
    try { r = importRobot(file); } catch (e) { throw new Refused(400, (e as Error).message); }
    if (!r.brain) throw new Refused(400, 'Train this robot before a ranked fight.');
    const f: Fighter = { design: r.design, brain: r.brain }, was = this.entry(player, source);
    const same = !!was?.ready && !!this.db.query('SELECT 1 FROM versions WHERE id = ? AND game = ? AND design = ? AND brain = ?').get(was.version_id, this.game, JSON.stringify(f.design), JSON.stringify(f.brain));
    const bad = same ? null : await this.problem(f.design, f.brain);
    if (bad) throw new Refused(400, bad);
    this.place(player, source);
    return { source, name: r.name, f, same };
  }
  /** The robot's entry if it has one. Refuses if the player is gone, or has no place left for it. */
  private place(player: string, source: string): Row | null {
    if (!this.db.query('SELECT 1 FROM players WHERE id = ?').get(player)) throw new Refused(401, 'You are not signed in.');
    const old = this.entry(player, source);
    if (!old || old.retired) {
      const { n } = this.db.query('SELECT count(*) AS n FROM robots WHERE player_id = ? AND retired = 0').get(player) as { n: number };
      if (n >= LIMITS.robots) throw new Refused(409, `You can have ${LIMITS.robots} robots on the leaderboard. Take one off in your account settings first.`);
    }
    return old;
  }
  /** Puts a robot on the leaderboard, or brings its entry up to this build and training. */
  private publish(player: string, { source, name, f, same }: Challenger): Row {
    // Looked up again: much can have happened while the fight ran. If the player took the robot off the leaderboard, the
    // fight still counts, or that would be a way out of a loss, but the robot stays off and needs no place.
    const now = this.entry(player, source), off = !!now && !!this.fighting.get(player)?.has(now.id), old = off ? now : this.place(player, source);
    if (old && same) this.db.query('UPDATE robots SET name = ?, retired = 0 WHERE id = ?').run(name, old.id);
    else this.store(old?.id ?? randomUUID(), player, name, f, START_ELO, source);
    if (off) this.db.query('UPDATE robots SET retired = 1 WHERE id = ?').run(now.id);
    return this.entry(player, source)!;
  }
  /** Takes a robot off the leaderboard. It keeps its rating, and comes back with its next ranked fight. */
  retire(player: string, id: string) {
    if (!this.db.query('UPDATE robots SET retired = 1 WHERE id = ? AND player_id = ?').run(id, player).changes) throw new Refused(404, 'That robot is not among your ranked robots.');
    this.fighting.get(player)?.add(id);
  }

  /** A ranked fight for a garage robot. The server picks the opponent and the seed, so neither can be chosen to win. */
  async fight(player: string, source: string, file: string) {
    if (this.fighting.has(player)) throw new Refused(429, 'Your last fight is still going.');
    const { n, last } = this.db.query('SELECT count(*) AS n, max(at) AS last FROM fights WHERE player_id = ? AND at > ?').get(player, Date.now() - DAY) as { n: number; last: number | null };
    if (n >= LIMITS.fightsPerDay) throw new Refused(429, `That was ${LIMITS.fightsPerDay} ranked fights in a day. Come back tomorrow.`);
    if (last && Date.now() - last < LIMITS.fightGapMs) throw new Refused(429, 'Give the ring a moment to be swept.');
    this.fighting.set(player, new Set());
    try {
      const me = await this.check(player, source, file), elo = this.entry(player, source)?.elo ?? START_ELO;
      const near = this.db.query('SELECT * FROM robots WHERE ready = 1 AND retired = 0 AND player_id IS NOT ? ORDER BY abs(elo - ?) LIMIT ?').all(player, elo, LIMITS.near) as Row[];
      if (!near.length) throw new Refused(409, 'There is no opponent yet.');
      const foe = near[randomInt(near.length)], seed = randomInt(2 ** 31);
      const o = await this.physics.fight([me.f, this.version(foe.version_id)!], seed);
      return this.record(player, me, foe, seed, o);
    } finally { this.fighting.delete(player); }
  }
  /** Stores the robot, the result and both ratings together, so a fight that failed leaves no trace. */
  private record(player: string, challenger: Challenger, foe: Row, seed: number, o: Outcome) {
    const id = randomUUID();
    this.db.transaction(() => {
      const me = this.publish(player, challenger);
      // Ratings may have moved while the fight ran.
      const now = [me, foe].map(r => this.db.query('SELECT elo, matches FROM robots WHERE id = ?').get(r.id) as { elo: number; matches: number } | null);
      if (!now[0] || !now[1]) throw new Refused(409, 'One of the robots was withdrawn during the fight.');
      // A physics glitch is nobody's fault, so it never touches the ratings.
      const counts = o.reason !== 'glitch', next = counts ? updateElo(now[0], now[1], o.winner === null ? .5 : 1 - o.winner) : [now[0].elo, now[1].elo];
      if (counts) [me, foe].forEach((r, i) => this.db.query('UPDATE robots SET elo = ?, matches = matches + 1, wins = wins + ?, losses = losses + ?, draws = draws + ? WHERE id = ?')
        .run(next[i], +(o.winner === i), +(o.winner === 1 - i), +(o.winner === null), r.id));
      this.db.query('INSERT INTO fights VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, Date.now(), this.game, seed, player, me.id, me.version_id, me.name, now[0].elo, next[0], foe.id, foe.version_id, foe.name, now[1].elo, next[1], o.winner, o.reason, o.time);
    })();
    return this.replay(id)!;
  }

  private static readonly ROBOT = `SELECT r.id, r.name, r.elo, r.wins, r.losses, r.draws, r.matches, r.ready, r.retired, r.source, r.player_id, p.name AS player, v.design
    FROM robots r JOIN versions v ON v.id = r.version_id LEFT JOIN players p ON p.id = r.player_id`;
  private view(r: Record<string, unknown>, viewer: string | null) {
    const { player_id, player, design, ready, retired, source, ...rest } = r, mine = player_id !== null && player_id === viewer;
    return { ...rest as { id: string; name: string; elo: number; wins: number; losses: number; draws: number; matches: number }, active: !!ready && !retired, owner: player_id === null ? 'house' : mine ? 'me' : 'other', player: player as string | null, source: mine ? source as string | null : null, design: JSON.parse(design as string) };
  }
  /** All of a player's robots, those off the leaderboard last. */
  mine(player: string) { return (this.db.query(`${Ranked.ROBOT} WHERE r.player_id = ? ORDER BY r.retired, r.created_at`).all(player) as Record<string, unknown>[]).map(r => this.view(r, player)); }
  board(viewer: string | null) {
    const list = this.db.query(`${Ranked.ROBOT} WHERE r.retired = 0 AND r.ready = 1 ORDER BY r.elo DESC LIMIT 100`).all() as Record<string, unknown>[];
    return list.map(r => ({ ...this.view(r, viewer), form: this.form(r.id as string) }));
  }
  /** A robot's latest results, oldest first. */
  private form(id: string): ('win' | 'loss' | 'draw')[] {
    const side = (own: 'a' | 'b', won: number) => `SELECT * FROM (SELECT at, CASE winner WHEN ${won} THEN 'win' WHEN ${1 - won} THEN 'loss' ELSE 'draw' END AS r FROM fights WHERE ${own}_robot = ?1 AND reason != 'glitch' ORDER BY at DESC LIMIT 8)`;
    return (this.db.query(`${side('a', 0)} UNION ALL ${side('b', 1)} ORDER BY at DESC LIMIT 8`).all(id) as { r: 'win' | 'loss' | 'draw' }[]).map(x => x.r).reverse();
  }
  /** Build and brain of a robot on the leaderboard, for a friendly fight in the browser. Replays show the same. */
  fighter(id: string) {
    const r = this.db.query('SELECT version_id FROM robots WHERE id = ? AND ready = 1 AND retired = 0').get(id) as { version_id: string } | null;
    return r && this.version(r.version_id);
  }

  private static readonly FIGHT = `SELECT f.*, EXISTS (SELECT 1 FROM versions WHERE id = f.a_version) AND EXISTS (SELECT 1 FROM versions WHERE id = f.b_version) AS kept FROM fights f`;
  private result(f: FightRow) {
    return {
      // Deleting an account deletes its robots, and with them the means to show their fights.
      id: f.id, at: f.at, seed: f.seed, winner: f.winner, reason: f.reason, time: f.time, replayable: f.game === this.game && !!f.kept,
      sides: [{ id: f.a_robot, name: f.a_name, eloBefore: f.a_before, eloAfter: f.a_after }, { id: f.b_robot, name: f.b_name, eloBefore: f.b_before, eloAfter: f.b_after }],
    };
  }
  /** The latest fights: everyone's, or those of one robot. */
  recent(robot: string | null = null) {
    return (this.db.query(`${Ranked.FIGHT} WHERE ?1 IS NULL OR f.a_robot = ?1 OR f.b_robot = ?1 ORDER BY f.at DESC LIMIT 25`).all(robot) as FightRow[]).map(f => this.result(f));
  }
  /** A fight with what the browser needs to show it. `data` is null once it can't be shown any more. */
  replay(id: string) {
    const f = this.db.query(`${Ranked.FIGHT} WHERE f.id = ?`).get(id) as FightRow | null;
    if (!f) return null;
    const match = this.result(f);
    return { match, data: match.replayable ? { fighters: [this.version(f.a_version)!, this.version(f.b_version)!], rules: RULES } : null };
  }
}
