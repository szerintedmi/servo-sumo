import type { Database } from 'bun:sqlite';
import { randomInt, randomUUID } from 'node:crypto';
import type { Outcome } from '../src/core/arena.ts';
import { trained } from '../src/core/brains.ts';
import { type Design, validateDesign } from '../src/core/design.ts';
import { expectedScore, fitRatings, places, START_ELO, tooClose } from '../src/core/elo.ts';
import { HOUSE } from '../src/core/house.ts';
import type { Fighter } from '../src/core/match.ts';
import { matchups, type Results, toughest } from '../src/core/matchups.ts';
import { robotXml } from '../src/core/mjcf.ts';
import { adaptBrain, type Brain, type Net } from '../src/core/policy.ts';
import { RULES } from '../src/core/rules.ts';
import { brainProblem, importRobot } from '../src/store/transfer.ts';
import { LIMITS, RATING } from './limits.ts';
import { Busy, type Physics } from './physics.ts';

/** The request is at fault; the message is for the player. */
export class Refused extends Error { constructor(public status: number, message: string) { super(message); } }

const DAY = 86_400_000;
/** How far off a first rating may be, and how much new training may change one. */
const SPREAD = 300, RETRAINED = 150;
/** How many robots the ranking lists, and in what order. Equal ratings need one too, so that everyone means the same neighbours. */
const LISTED = 100, BEST_FIRST = 'ORDER BY r.elo DESC, r.id';

/** How far a rating is on its way to being settled, from 0 to just under 1. What is known grows with 1 / margin². */
function progress({ margin, matches }: { margin: number; matches: number }): number {
  const known = (m: number) => 1 / m ** 2 - 1 / SPREAD ** 2;
  return matches ? Math.min(.99, Math.max(matches / RATING.most, known(margin) / known(RATING.margin))) : 0;
}

/** How often each pair meets before a rating is settled, with so many opponents for everyone. */
export const meetings = (foes: number) => Math.min(RATING.each, Math.floor(RATING.meetings / Math.max(1, foes)));
type Meetings = { tries: number; n: number } | undefined;
/** Whether a pair glitched so often that it gets no more fights in the background. */
const hopeless = (m: Meetings) => !!m && m.tries - m.n >= RATING.pairGlitches;
/** Whether a pair has yet to meet that often. Glitches don't count. */
const unmet = (m: Meetings, least: number) => (m?.n ?? 0) < least && !hopeless(m);

interface Row { id: string; player_id: string | null; name: string; version_id: string; elo: number; wins: number; losses: number; draws: number; matches: number; margin: number; settled: number; ready: number; retired: number }
/** Fights between the current versions of two robots. `tries` counts glitches too. */
interface Met { a: string; b: string; tries: number; n: number; score: number }
/** A checked robot on its way into a ranked fight. `same`: just as it already is on the leaderboard. */
interface Challenger { source: string; name: string; f: Fighter; same: boolean }
interface FightRow { id: string; at: number; game: string; seed: number; a_robot: string; a_version: string; a_name: string; a_before: number; a_after: number; b_robot: string; b_version: string; b_name: string; b_before: number; b_after: number; winner: 0 | 1 | null; reason: Outcome['reason']; time: number; /** Both fighters are still stored. */ kept: number }

export class Ranked {
  /** Players with a fight under way, and which of their robots they took off the leaderboard meanwhile. */
  private fighting = new Map<string, Set<string>>();
  /** Versions the physics could not cope with in the background, and how often. */
  private failed = new Map<string, number>();
  /** Told when there may be something new to rate. */
  onChange = () => {};
  constructor(private db: Database, private physics: Pick<Physics, 'fight' | 'weigh'>, readonly game: string) {}

  /** Puts the built-in robots in place, and checks every robot again if the game has changed. */
  async open(house: Record<string, { brain?: unknown; elo?: unknown }>) {
    for (const h of HOUSE) {
      const f = house[h.id], b = f?.brain, old = this.db.query('SELECT version_id FROM robots WHERE id = ?').get(h.id) as { version_id: string } | null;
      if (!b || brainProblem(b)) { this.db.query('UPDATE robots SET ready = 0 WHERE id = ?').run(h.id); continue; }
      const brain = adaptBrain(b as Brain, robotXml(h.design, 'a').motors, 1), had = old && this.version(old.version_id), elo = typeof f.elo === 'number' && Number.isFinite(f.elo) ? f.elo : START_ELO;
      if (!had || JSON.stringify(had) !== JSON.stringify({ design: h.design, brain })) this.store(h.id, null, h.name, { design: h.design, brain }, elo);
      // The tournament that comes with the game knows them better than any earlier version's fights here.
      this.db.query('UPDATE robots SET prior = ?, spread = ? WHERE id = ?').run(elo, SPREAD, h.id);
    }
    this.db.query(`UPDATE robots SET retired = 1 WHERE player_id IS NULL AND id NOT IN (${HOUSE.map(() => '?').join()})`).run(...HOUSE.map(h => h.id));
    const stale = this.db.query('SELECT r.id, v.id AS version, v.design, v.brain FROM robots r JOIN versions v ON v.id = r.version_id WHERE v.game != ? AND r.retired = 0').all(this.game) as { id: string; version: string; design: string; brain: string }[];
    for (const r of stale) {
      const ok = !(await this.problem(JSON.parse(r.design), JSON.parse(r.brain)));
      // A player's robot that no longer passes leaves the leaderboard, so it doesn't take up one of their places.
      this.db.query('UPDATE robots SET ready = ?1, retired = CASE WHEN player_id IS NULL THEN retired ELSE 1 - ?1 END WHERE id = ?2').run(+ok, r.id);
      if (ok) { this.db.query('UPDATE versions SET game = ? WHERE id = ?').run(this.game, r.version); this.startOver(r.id); }
    }
    this.rerate();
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
  /** Forgets the fights so far, which were another version's or another game's. The rating stays as a first guess. */
  private startOver(id: string) {
    this.db.query(`UPDATE robots SET prior = CASE WHEN player_id IS NULL THEN prior ELSE elo END, spread = min(?1, sqrt(margin * margin + ?2)), margin = min(?1, sqrt(margin * margin + ?2)),
      settled = 0, wins = 0, losses = 0, draws = 0, matches = 0 WHERE id = ?3`).run(SPREAD, RETRAINED ** 2, id);
  }
  /** Adds a version, and the robot if it is new. A new version starts near the rating of the one before. */
  private store(id: string, player: string | null, name: string, f: Fighter, elo: number, source: string | null = null) {
    const v = randomUUID(), now = Date.now(), known = !!this.db.query('SELECT 1 FROM robots WHERE id = ?').get(id);
    this.db.transaction(() => {
      this.db.query(`INSERT INTO robots (id, player_id, name, version_id, elo, prior, created_at, updated_at, source) VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6, ?6, ?7)
        ON CONFLICT (id) DO UPDATE SET name = ?3, version_id = ?4, ready = 1, retired = 0, updated_at = ?6`).run(id, player, name, v, elo, now, source);
      this.db.query('INSERT INTO versions (id, robot_id, design, brain, game, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(v, id, JSON.stringify(f.design), JSON.stringify(f.brain), this.game, now);
      if (known) this.startOver(id);
    })();
  }
  /** The player's entry for one garage robot. */
  private entry(player: string, source: string) { return this.db.query('SELECT * FROM robots WHERE player_id = ? AND source = ?').get(player, source) as Row | null; }

  /** Reads and checks a garage robot before a fight. Stores nothing. `file` is what the garage exports. */
  private async check(player: string, source: string, file: string): Promise<Challenger> {
    let r: ReturnType<typeof importRobot>;
    try { r = importRobot(file); } catch (e) { throw new Refused(400, (e as Error).message); }
    if (!r.brain || !trained(r.brain)) throw new Refused(400, 'Train this robot before a ranked fight.');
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
    // Back after a break, it first has to meet those who came meanwhile.
    if (old && same) this.db.query('UPDATE robots SET name = ?, settled = CASE WHEN retired THEN 0 ELSE settled END, retired = 0 WHERE id = ?').run(name, old.id);
    else this.store(old?.id ?? randomUUID(), player, name, f, START_ELO, source);
    if (off) this.db.query('UPDATE robots SET retired = 1 WHERE id = ?').run(now.id);
    return this.entry(player, source)!;
  }
  /** Takes a robot off the leaderboard. It keeps its rating, and comes back with its next ranked fight. */
  retire(player: string, id: string) {
    if (!this.db.query('UPDATE robots SET retired = 1 WHERE id = ? AND player_id = ?').run(id, player).changes) throw new Refused(404, 'That robot is not among your ranked robots.');
    this.fighting.get(player)?.add(id);
    this.onChange();
  }

  /** What happened between the current versions of robots that may fight, and `also`. */
  private met(also: string[] = []): Met[] {
    const here = also.map(() => '?').join(), on = (r: string) => `(${r}.ready = 1 AND ${r}.retired = 0 OR ${r}.id IN (${here}))`;
    return this.db.query(`SELECT a.id AS a, b.id AS b, count(*) AS tries, sum(f.reason != 'glitch') AS n, sum(CASE WHEN f.reason = 'glitch' THEN 0 WHEN f.winner IS NULL THEN .5 ELSE 1 - f.winner END) AS score
      FROM robots a CROSS JOIN fights f ON f.a_version = a.version_id JOIN robots b ON b.id = f.b_robot AND b.version_id = f.b_version
      WHERE f.game = ? AND ${on('a')} AND ${on('b')} GROUP BY a.id, b.id`).all(this.game, ...also, ...also) as Met[];
  }
  /**
   * How everyone on the leaderboard did against each other, for the current versions only. `pairs` holds places in `ids` and
   * then a's wins, draws and losses; a pair comes once. Kept this short because there can be thousands. `robot`: only its pairs.
   */
  matchups(robot: string | null = null): Results {
    const rows = this.db.query(`SELECT a.id AS a, b.id AS b, a.name AS an, b.name AS bn, sum(f.winner IS 0) AS won, sum(f.winner IS NULL) AS drawn, sum(f.winner IS 1) AS lost
      FROM robots a CROSS JOIN fights f ON f.a_version = a.version_id JOIN robots b ON b.id = f.b_robot AND b.version_id = f.b_version
      WHERE f.game = ? AND f.reason != 'glitch' AND a.ready = 1 AND a.retired = 0 AND b.ready = 1 AND b.retired = 0 ${robot === null ? '' : 'AND ? IN (a.id, b.id)'} GROUP BY a.id, b.id`).all(this.game, ...(robot === null ? [] : [robot])) as { a: string; b: string; an: string; bn: string; won: number; drawn: number; lost: number }[];
    const at = new Map<string, number>(), names: string[] = [], pairs = new Map<string, [number, number, number, number, number]>();
    const place = (id: string, name: string) => { if (!at.has(id)) { at.set(id, at.size); names.push(name); } return at.get(id)!; };
    for (const r of rows) {
      const a = place(r.a, r.an), b = place(r.b, r.bn), turned = pairs.get(`${b} ${a}`);
      if (turned) { turned[2] += r.lost; turned[3] += r.drawn; turned[4] += r.won; } else pairs.set(`${a} ${b}`, [a, b, r.won, r.drawn, r.lost]);
    }
    return { ids: [...at.keys()], names, pairs: [...pairs.values()] };
  }
  /** The robots that may have fights in the background, on either side. */
  private eligible<R extends { id: string; version_id: string; player_id: string | null; born: number }>(field: R[]): R[] {
    // Also counts fights against robots that have left or changed since.
    const glitches = new Map((this.db.query(`SELECT v, count(*) AS n FROM (SELECT a_version AS v FROM fights WHERE reason = 'glitch' AND game = ?1 UNION ALL SELECT b_version FROM fights WHERE reason = 'glitch' AND game = ?1) GROUP BY v`).all(this.game) as { v: string; n: number }[]).map(g => [g.v, g.n]));
    return field.filter(r => (this.failed.get(r.version_id) ?? 0) < 3 && (glitches.get(r.version_id) ?? 0) < RATING.glitches && !(r.player_id && this.tooMany(r.player_id, r.born)));
  }
  /** Fits all ratings to the results. Returns how often each pair met, under both orders of their ids. `also`: robots off the leaderboard to include. */
  private rerate(also: string[] = []): Map<string, { tries: number; n: number }> {
    const list = this.db.query(`SELECT r.id, r.player_id, r.version_id, r.elo, r.margin, r.settled, r.prior, r.spread, r.ready = 1 AND r.retired = 0 AS active, v.created_at AS born FROM robots r JOIN versions v ON v.id = r.version_id
      WHERE r.ready = 1 AND r.retired = 0 OR r.id IN (${also.map(() => '?').join()})`).all(...also) as { id: string; player_id: string | null; version_id: string; elo: number; margin: number; settled: number; prior: number; spread: number; active: number; born: number }[];
    const at = new Map(list.map((r, i) => [r.id, i])), counted = list.map(() => 0), all = this.met(also), met = all.map(m => ({ ...m, a: at.get(m.a)!, b: at.get(m.b)! }));
    const pairs = new Map<string, { tries: number; n: number }>();
    for (const m of all) {
      counted[at.get(m.a)!] += m.n; counted[at.get(m.b)!] += m.n;
      for (const k of [`${m.a} ${m.b}`, `${m.b} ${m.a}`]) { const p = pairs.get(k); if (p) { p.tries += m.tries; p.n += m.n; } else pairs.set(k, { tries: m.tries, n: m.n }); }
    }
    const save = this.db.query('UPDATE robots SET elo = ?, margin = ?, settled = ? WHERE id = ?');
    const fits = fitRatings(list, met), settled = list.map(r => r.settled);
    // The same number for every pair, or one would wait for fights that the other doesn't want.
    const field = this.eligible(list.filter(r => r.active)), able = new Set(field.map(r => at.get(r.id)!)), least = meetings(field.length - 1);
    // Only settled opponents have to be met: a newcomer meets everyone itself. Who is settled stays so while the rating is
    // sure enough, also when the number goes up because somebody left. `rate` makes up for what they miss.
    const missing = (i: number) => least > 0 && able.has(i) && [...able].some(j => j !== i && settled[j] && unmet(pairs.get(`${list[i].id} ${list[j].id}`), least));
    // One after another, so that of two that settle together the second still waits for their fights.
    for (const i of list.map((_, i) => i).sort((a, b) => counted[a] - counted[b])) settled[i] = +((fits[i].margin <= RATING.margin || counted[i] >= RATING.most) && (!!settled[i] || !missing(i)));
    this.db.transaction(() => fits.forEach(({ elo, margin }, i) => {
      const r = list[i];
      if (Math.abs(elo - r.elo) > 1e-3 || Math.abs(margin - r.margin) > 1e-3 || settled[i] !== r.settled) save.run(elo, margin, settled[i], r.id);
    }))();
    return pairs;
  }

  /**
   * Runs one fight for the robot that needs it most, behind everything players wait for. False if there is nobody left to help.
   * First it meets everyone a few times, as a rating can't tell who has trouble with whom. After that, those it has met
   * least and that are near its rating, as the others would tell us little. With every rating settled, pairs that still
   * have not met often enough do so, for instance because one of them could not fight for a while. Last come neighbours in
   * the ranking that are too close to tell apart.
   */
  async rate(): Promise<boolean> {
    const pairs = this.rerate();
    type Entry = Row & { born: number };
    const field = this.db.query(`SELECT r.*, v.created_at AS born FROM robots r JOIN versions v ON v.id = r.version_id WHERE r.ready = 1 AND r.retired = 0 ${BEST_FIRST}`).all() as Entry[];
    const tries = new Map<string, number>();
    for (const [k, p] of pairs) { const [id] = k.split(' '); tries.set(id, (tries.get(id) ?? 0) + p.tries); }
    // Whoever may not have these fights is no opponent in them either.
    const sound = this.eligible(field), least = meetings(sound.length - 1), queue = sound.sort((a, b) => a.settled - b.settled || (tries.get(a.id) ?? 0) - (tries.get(b.id) ?? 0));
    for (const me of queue) {
      // Settled robots come last and only make up for meetings. With this many robots there are none to make up for.
      if (me.settled && !least) break;
      const foes = sound.filter(r => r.id !== me.id && !hopeless(pairs.get(`${me.id} ${r.id}`)));
      const due = foes.filter(r => unmet(pairs.get(`${me.id} ${r.id}`), least)), choice = due.length || me.settled ? due : foes;
      if (!choice.length) continue;
      const worth = (r: Entry) => { const p = expectedScore(me.elo, r.elo); return p * (1 - p) / (1 + (pairs.get(`${me.id} ${r.id}`)?.tries ?? 0)) * (1 + Math.random() / 10); };
      const foe = choice.map(r => ({ r, w: worth(r) })).reduce((a, b) => (b.w > a.w ? b : a)).r;
      await this.quietFight(me, foe);
      return true;
    }
    const tie = this.tie(field.slice(0, LISTED), new Set(sound.map(r => r.id)), pairs);
    if (tie) await this.quietFight(...tie);
    return !!tie;
  }
  /**
   * The highest neighbours in the ranking that need more fights against each other. Their ratings can stay too close after
   * hundreds of fights that they nearly always win, while an even fight tells the most. `list`: the ranking as everyone sees
   * it. `able`: who may have these fights. Those next to a robot that may not don't fight past it.
   */
  private tie(list: Row[], able: Set<string>, pairs: Map<string, Meetings>): [Row, Row] | null {
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1], b = list[i];
      if ([a, b].every(r => r.settled && able.has(r.id)) && tooClose(a, b, RATING.apart) && unmet(pairs.get(`${a.id} ${b.id}`), RATING.direct)) return [a, b];
    }
    return null;
  }
  /** One fight in the background, with the sides drawn by lot. */
  private async quietFight(a: Row, b: Row) {
    const seed = randomInt(2 ** 31), sides = randomInt(2) ? [a, b] : [b, a];
    try {
      const o = await this.physics.fight([this.version(sides[0].version_id)!, this.version(sides[1].version_id)!], seed, true);
      this.recordQuiet(sides, seed, o);
      for (const r of sides) this.failed.delete(r.version_id);
    } catch (e) { for (const r of sides) this.failed.set(r.version_id, (this.failed.get(r.version_id) ?? 0) + 1); throw e; }
  }
  /** Whether the player had enough other versions in the day before this one. After a day it gets its turn anyway. */
  private tooMany(player: string, born: number) {
    if (born < Date.now() - DAY) return false;
    const { n } = this.db.query('SELECT count(*) AS n FROM robots r JOIN versions v ON v.robot_id = r.id WHERE r.player_id = ? AND v.created_at > ? AND v.created_at < ?').get(player, born - DAY, born) as { n: number };
    return n >= RATING.versionsPerDay;
  }
  private recordQuiet(sides: Row[], seed: number, o: Outcome) {
    this.db.transaction(() => {
      // Much can have happened while it ran. A result of a robot that left or was trained again is of no use.
      const now = sides.map(r => this.db.query('SELECT * FROM robots WHERE id = ? AND version_id = ? AND ready = 1 AND retired = 0').get(r.id, r.version_id) as Row | null);
      if (!now[0] || !now[1]) return;
      const [a, b] = now, won = o.winner === null ? null : now[o.winner], lost = o.winner === null ? null : now[1 - o.winner];
      // While ratings are rough, a surprise only means that one was wrong. At least one mostly is a little: settled robots hardly get any fights.
      const upset = !!won && !!lost && lost.elo - won.elo >= Math.max(RATING.upset, 2 * Math.hypot(won.margin, lost.margin));
      this.write(randomUUID(), null, seed, a!, b!, o, !upset);
    })();
  }
  /** Stores a fight and what it does to the ratings. `current`: b has not been trained again meanwhile, so it still counts. */
  private write(id: string, player: string | null, seed: number, a: Row, b: Row, o: Outcome, quiet: boolean, current = true) {
    const both = [a, b], elos = () => both.map(r => (this.db.query('SELECT elo FROM robots WHERE id = ?').get(r.id) as { elo: number }).elo), before = elos();
    this.db.query(`INSERT INTO fights (id, at, game, seed, player_id, a_robot, a_version, a_name, a_before, a_after, b_robot, b_version, b_name, b_before, b_after, winner, reason, time, quiet)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, Date.now(), this.game, seed, player, a.id, a.version_id, a.name, before[0], before[0], b.id, b.version_id, b.name, before[1], before[1], o.winner, o.reason, o.time, +quiet);
    // A physics glitch is nobody's fault, so it never touches the ratings.
    if (o.reason === 'glitch') return;
    both.forEach((r, i) => (i && !current) || this.db.query('UPDATE robots SET matches = matches + 1, wins = wins + ?, losses = losses + ?, draws = draws + ? WHERE id = ?').run(+(o.winner === i), +(o.winner === 1 - i), +(o.winner === null), r.id));
    this.rerate(both.map(r => r.id));
    this.db.query('UPDATE fights SET a_after = ?, b_after = ? WHERE id = ?').run(...elos() as [number, number], id);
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
      const now = this.db.query('SELECT version_id FROM robots WHERE id = ?').get(foe.id) as { version_id: string } | null;
      if (!now) throw new Refused(409, 'One of the robots was withdrawn during the fight.');
      // First without this fight, so that what follows is its doing alone.
      this.rerate([me.id, foe.id]);
      this.write(id, player, seed, me, foe, o, false, now.version_id === foe.version_id);
    })();
    this.onChange();
    return this.replay(id)!;
  }

  private static readonly ROBOT = `SELECT r.id, r.version_id, r.name, r.elo, r.wins, r.losses, r.draws, r.matches, r.margin, r.settled, r.ready, r.retired, r.source, r.player_id, p.name AS player, v.design, json_extract(v.brain, '$.net') AS net
    FROM robots r JOIN versions v ON v.id = r.version_id LEFT JOIN players p ON p.id = r.player_id`;
  private view(r: Record<string, unknown>, viewer: string | null) {
    const { player_id, version_id: _, player, design, net, ready, retired, settled, source, ...rest } = r, mine = player_id !== null && player_id === viewer;
    return { ...rest as { id: string; name: string; elo: number; margin: number; wins: number; losses: number; draws: number; matches: number }, settled: !!settled, progress: settled ? 1 : progress(rest as { margin: number; matches: number }), active: !!ready && !retired, owner: player_id === null ? 'house' : mine ? 'me' : 'other', player: player as string | null, source: mine ? source as string | null : null, design: JSON.parse(design as string), /** null: the standard one. */ net: net === null ? null : JSON.parse(net as string) as Net };
  }
  /** All of a player's robots, those off the leaderboard last. */
  mine(player: string) { return (this.db.query(`${Ranked.ROBOT} WHERE r.player_id = ? ORDER BY r.retired, r.created_at`).all(player) as Record<string, unknown>[]).map(r => this.view(r, player)); }
  board(viewer: string | null) {
    const list = this.db.query(`${Ranked.ROBOT} WHERE r.retired = 0 AND r.ready = 1 ${BEST_FIRST} LIMIT ${LISTED}`).all() as Record<string, unknown>[];
    const place = places(list as unknown as { elo: number; margin: number; settled: boolean }[]);
    return list.map((r, i) => ({ ...this.view(r, viewer), rank: place[i], form: this.form(r.version_id as string) }));
  }
  /** The board with everyone's toughest rival, who may be too far down to be listed. Goes through all fights, so only for those who need it. */
  ranking(viewer: string | null) { const met = matchups(this.matchups()); return this.board(viewer).map(r => ({ ...r, toughest: toughest(met, r.id) })); }
  /** One robot on the leaderboard, however far down, and all it has met. `place`: by Elo alone, which it has before its rank. */
  profile(id: string, viewer: string | null) {
    const one = (where: string, ...p: string[]) => this.db.query(`${Ranked.ROBOT} WHERE r.retired = 0 AND r.ready = 1 AND ${where}`).all(...p) as Record<string, unknown>[], [r] = one('r.id = ?', id);
    if (!r) return null;
    const field = this.db.query('SELECT r.id, r.elo, r.margin, r.settled FROM robots r WHERE r.retired = 0 AND r.ready = 1 ' + BEST_FIRST).all() as { id: string; elo: number; margin: number; settled: boolean }[], at = field.findIndex(x => x.id === id);
    const { ids, pairs } = this.matchups(id), met = new Map(pairs.map(([a, b, won, drawn, lost]) => (ids[a] === id ? [ids[b], { won, drawn, lost }] : [ids[a], { won: lost, drawn, lost: won }])));
    return {
      robot: { ...this.view(r, viewer), rank: places(field)[at], form: this.form(r.version_id as string) }, place: at + 1, of: field.length,
      rivals: one(`r.id IN (${[...met].map(() => '?').join()})`, ...met.keys()).map(x => ({ ...this.view(x, viewer), ...met.get(x.id as string)! })),
    };
  }
  /** A version's latest results under the current game, oldest first. */
  private form(id: string): ('win' | 'loss' | 'draw')[] {
    const side = (own: 'a' | 'b', won: number) => `SELECT * FROM (SELECT at, CASE winner WHEN ${won} THEN 'win' WHEN ${1 - won} THEN 'loss' ELSE 'draw' END AS r FROM fights WHERE ${own}_version = ?1 AND game = ?2 AND reason != 'glitch' ORDER BY at DESC LIMIT 8)`;
    return (this.db.query(`${side('a', 0)} UNION ALL ${side('b', 1)} ORDER BY at DESC LIMIT 8`).all(id, this.game) as { r: 'win' | 'loss' | 'draw' }[]).map(x => x.r).reverse();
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
  /** The latest fights: all of one robot's, or everyone's without those run only for the ratings. */
  recent(robot: string | null = null) {
    return (this.db.query(`${Ranked.FIGHT} WHERE ${robot === null ? 'f.quiet = 0' : 'f.a_robot = ?1 OR f.b_robot = ?1'} ORDER BY f.at DESC LIMIT 25`).all(...(robot === null ? [] : [robot])) as FightRow[]).map(f => this.result(f));
  }
  /** A fight with what the browser needs to show it. `data` is null once it can't be shown any more. */
  replay(id: string) {
    const f = this.db.query(`${Ranked.FIGHT} WHERE f.id = ?`).get(id) as FightRow | null;
    if (!f) return null;
    const match = this.result(f);
    return { match, data: match.replayable ? { fighters: [this.version(f.a_version)!, this.version(f.b_version)!], rules: RULES } : null };
  }
}
