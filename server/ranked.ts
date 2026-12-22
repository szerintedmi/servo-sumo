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
import type { Physics } from './physics.ts';

/** The request is at fault; the message is for the player. */
export class Refused extends Error { constructor(public status: number, message: string) { super(message); } }

export const LIMITS = { robots: 5, fightsPerDay: 200, fightGapMs: 3000, versionsPerDay: 50, /** An opponent is drawn from this many of the nearest by Elo. */ near: 6 };
const DAY = 86_400_000;

interface Row { id: string; player_id: string | null; name: string; version_id: string; elo: number; wins: number; losses: number; draws: number; matches: number }
interface FightRow { id: string; at: number; game: string; seed: number; a_robot: string; a_version: string; a_name: string; a_before: number; a_after: number; b_robot: string; b_version: string; b_name: string; b_before: number; b_after: number; winner: 0 | 1 | null; reason: Outcome['reason']; time: number }

export class Ranked {
  private fighting = new Set<string>();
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
      this.db.query('UPDATE robots SET ready = ? WHERE id = ?').run(+ok, r.id);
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
    } catch (e) { console.error('robot check failed', e); return 'The physics engine rejected this robot.'; }
  }
  private version(id: string): Fighter | null {
    const v = this.db.query('SELECT design, brain FROM versions WHERE id = ?').get(id) as { design: string; brain: string } | null;
    return v && { design: JSON.parse(v.design), brain: JSON.parse(v.brain) };
  }
  /** Adds a version, and the robot if it is new. Its rating stays: training is how a robot climbs. */
  private store(id: string, player: string | null, name: string, f: Fighter, elo: number) {
    const v = randomUUID(), now = Date.now();
    this.db.transaction(() => {
      this.db.query(`INSERT INTO robots (id, player_id, name, version_id, elo, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
        ON CONFLICT (id) DO UPDATE SET name = ?3, version_id = ?4, ready = 1, retired = 0, updated_at = ?6`).run(id, player, name, v, elo, now);
      this.db.query('INSERT INTO versions (id, robot_id, design, brain, game, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(v, id, JSON.stringify(f.design), JSON.stringify(f.brain), this.game, now);
    })();
  }
  private own(player: string, id: string): Row {
    const r = this.db.query('SELECT * FROM robots WHERE id = ? AND player_id = ? AND retired = 0').get(id, player) as Row | null;
    if (!r) throw new Refused(404, 'That robot is not among your ranked robots.');
    return r;
  }

  /** Enters a robot, or gives one that is already in its latest build and training. `file` is what the garage exports. */
  async enter(player: string, file: string, id?: string) {
    if (id) this.own(player, id);
    let r: ReturnType<typeof importRobot>;
    try { r = importRobot(file); } catch (e) { throw new Refused(400, (e as Error).message); }
    if (!r.brain) throw new Refused(400, 'Train this robot before it enters the ranking.');
    const bad = await this.problem(r.design, r.brain);
    if (bad) throw new Refused(400, bad);
    // Counted after the last wait, so two requests at once can't both slip under a limit.
    const n = (sql: string, ...p: (string | number)[]) => (this.db.query(sql).get(...p) as { n: number }).n;
    if (id) this.own(player, id);
    else if (n('SELECT count(*) AS n FROM robots WHERE player_id = ? AND retired = 0', player) >= LIMITS.robots) throw new Refused(409, `You can have ${LIMITS.robots} robots in the ranking. Retire one first.`);
    if (n('SELECT count(*) AS n FROM versions v JOIN robots r ON r.id = v.robot_id WHERE r.player_id = ? AND v.created_at > ?', player, Date.now() - DAY) >= LIMITS.versionsPerDay) throw new Refused(429, 'That is a lot of updates for one day. Try again tomorrow.');
    const to = id ?? randomUUID();
    this.store(to, player, r.name, { design: r.design, brain: r.brain }, START_ELO);
    return this.robot(to, player);
  }
  retire(player: string, id: string) { this.own(player, id); this.db.query('UPDATE robots SET retired = 1 WHERE id = ?').run(id); }

  /** The server picks the opponent and the seed, so neither can be chosen to win. */
  async fight(player: string, id: string) {
    const me = this.own(player, id);
    if (!(this.db.query('SELECT ready FROM robots WHERE id = ?').get(id) as { ready: number }).ready) throw new Refused(409, 'The game has changed since this robot was entered. Train it again and update it.');
    if (this.fighting.has(player)) throw new Refused(429, 'Your last fight is still going.');
    const { n, last } = this.db.query('SELECT count(*) AS n, max(at) AS last FROM fights WHERE player_id = ? AND at > ?').get(player, Date.now() - DAY) as { n: number; last: number | null };
    if (n >= LIMITS.fightsPerDay) throw new Refused(429, `That was ${LIMITS.fightsPerDay} ranked fights in a day. Come back tomorrow.`);
    if (last && Date.now() - last < LIMITS.fightGapMs) throw new Refused(429, 'Give the ring a moment to be swept.');
    const near = this.db.query('SELECT * FROM robots WHERE ready = 1 AND retired = 0 AND player_id IS NOT ? ORDER BY abs(elo - ?) LIMIT ?').all(player, me.elo, LIMITS.near) as Row[];
    if (!near.length) throw new Refused(409, 'There is no opponent yet.');
    const foe = near[randomInt(near.length)], seed = randomInt(2 ** 31);
    this.fighting.add(player);
    try {
      const o = await this.physics.fight([this.version(me.version_id)!, this.version(foe.version_id)!], seed);
      return this.record(player, me, foe, seed, o);
    } finally { this.fighting.delete(player); }
  }
  private record(player: string, me: Row, foe: Row, seed: number, o: Outcome) {
    const id = randomUUID();
    this.db.transaction(() => {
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

  private static readonly ROBOT = `SELECT r.id, r.name, r.elo, r.wins, r.losses, r.draws, r.matches, r.ready, r.player_id, p.name AS player, v.design
    FROM robots r JOIN versions v ON v.id = r.version_id LEFT JOIN players p ON p.id = r.player_id`;
  private view(r: Record<string, unknown>, viewer: string | null) {
    const { player_id, player, design, ready, ...rest } = r;
    return { ...rest, ready: !!ready, owner: player_id === null ? 'house' : player_id === viewer ? 'me' : 'other', player, design: JSON.parse(design as string) };
  }
  robot(id: string, viewer: string | null) { return this.view(this.db.query(`${Ranked.ROBOT} WHERE r.id = ?`).get(id) as Record<string, unknown>, viewer); }
  mine(player: string) { return (this.db.query(`${Ranked.ROBOT} WHERE r.player_id = ? AND r.retired = 0 ORDER BY r.created_at`).all(player) as Record<string, unknown>[]).map(r => this.view(r, player)); }
  board(viewer: string | null) { return (this.db.query(`${Ranked.ROBOT} WHERE r.retired = 0 AND r.ready = 1 ORDER BY r.elo DESC LIMIT 100`).all() as Record<string, unknown>[]).map(r => this.view(r, viewer)); }

  private result(f: FightRow) {
    return {
      id: f.id, at: f.at, seed: f.seed, ranked: true, winner: f.winner, reason: f.reason, time: f.time, replayable: f.game === this.game,
      sides: [{ id: f.a_robot, name: f.a_name, eloBefore: f.a_before, eloAfter: f.a_after }, { id: f.b_robot, name: f.b_name, eloBefore: f.b_before, eloAfter: f.b_after }],
    };
  }
  recent(robot?: string) {
    const rows = robot ? this.db.query('SELECT * FROM fights WHERE a_robot = ?1 OR b_robot = ?1 ORDER BY at DESC LIMIT 50').all(robot) : this.db.query('SELECT * FROM fights ORDER BY at DESC LIMIT 50').all();
    return (rows as FightRow[]).map(f => this.result(f));
  }
  /** A fight with what the browser needs to show it. `data` is null once it can't be shown any more. */
  replay(id: string) {
    const f = this.db.query('SELECT * FROM fights WHERE id = ?').get(id) as FightRow | null;
    if (!f) return null;
    const a = this.version(f.a_version), b = this.version(f.b_version), can = f.game === this.game && a && b;
    return { match: { ...this.result(f), replayable: !!can }, data: can ? { fighters: [a, b], rules: RULES } : null };
  }
}
