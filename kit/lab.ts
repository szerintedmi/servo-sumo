import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import houseFile from '../public/house-brains.json' with { type: 'json' };
import { Arena } from '../src/core/arena.ts';
import { type Design, designStats, validateDesign } from '../src/core/design.ts';
import { HOUSE } from '../src/core/house.ts';
import { type Fighter, Match } from '../src/core/match.ts';
import { robotXml } from '../src/core/mjcf.ts';
import { loadPhysics } from '../src/core/physics.ts';
import { adaptBrain, type Brain, type Net, NET_LIMITS, newBrain, paramCount, STANDARD_NET } from '../src/core/policy.ts';
import { RULES } from '../src/core/rules.ts';
import { AUTO_BASICS, type Drill, DRILL_ES, type EsOptions, Trainer } from '../src/core/training.ts';
import { cleanName, exportRobot, importRobot, netProblem, refitBrain } from '../src/store/transfer.ts';
import type { RobotRecord } from '../src/store/types.ts';
import type { WorkerPool } from '../src/workers/protocol.ts';
import { Problem } from './commands.ts';
import { Lock } from './lock.ts';
import { Online } from './online.ts';

export interface Robot { name: string; design: Design; brain: Brain | null }
/** A robot in the garage. Its id stays through training, rebuilding and renaming, and the ranking knows the robot by it. */
export interface Own extends Robot { id: string }
export const slug = (s: string) => s.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
const state = (r: Robot) => JSON.stringify([r.design, r.brain]);
const motors = (d: Design) => robotXml(d, 'a').motors;
const fitted = (r: Robot): Fighter => ({ design: r.design, brain: r.brain ? adaptBrain(r.brain, motors(r.design), 1) : newBrain(motors(r.design), 1) });
const HOUSE_BRAINS = (houseFile as { robots: Record<string, { brain: Brain }> }).robots;

interface Run { robot: string; /** The robot's own id: another program may rename it meanwhile. */ id?: string; lesson: string; drill: Drill; round: number; of: number; score: number | null; average: number | null; seconds: number; state: 'running' | 'finished' | 'stopped' | 'failed'; error?: string }

/** The garage on this computer: robots as files, practice fights and training. */
export class Lab {
  readonly online: Online;
  /** Around every look at the garage's files that a change depends on, because other programs share them. */
  readonly lock: Lock;
  private dir: string; private makePool: (size?: number) => WorkerPool;
  private run: Run | null = null; private halt = false; private pool: WorkerPool | null = null;
  /** Settles when the running training has ended and is saved. */
  done: Promise<void> = Promise.resolve();
  constructor(makePool: (size?: number) => WorkerPool, dir = process.env.SERVO_SUMO_DIR || join(homedir(), '.servo-sumo')) {
    this.dir = dir; this.makePool = makePool;
    mkdirSync(join(dir, 'rivals'), { recursive: true });
    this.lock = new Lock(join(dir, '.lock'));
    this.online = new Online(this, dir);
  }

  // ---- files
  private path(name: string) { const s = slug(name); if (!s) throw new Problem('A name needs letters or numbers.'); return join(this.dir, `${s}.robot.json`); }
  /** What the server and the website's garage accept. */
  file(r: Robot): unknown { return JSON.parse(exportRobot(r as RobotRecord)); }
  private write(path: string, r: Robot | Own) {
    // Whatever could not be read again must not replace a good file.
    const text = JSON.stringify({ ...this.file(r) as object, ...('id' in r && { id: r.id }) });
    try { importRobot(text); } catch (e) { throw new Problem(`${r.name} was not saved. ${(e as Error).message}`); }
    // Renamed into place, so a stop halfway never leaves half a robot.
    this.lock.run(() => { writeFileSync(`${path}.tmp`, text); renameSync(`${path}.tmp`, path); });
  }
  private read(path: string): Robot {
    let text: string;
    try { text = readFileSync(path, 'utf8'); } catch { throw new Problem(`There is no file ${path}.`); }
    try { return importRobot(text); } catch (e) { throw new Problem(`${path}: ${(e as Error).message}`); }
  }
  /** The id in a garage file, if it has one. */
  private idAt(path: string): string | null {
    try { const { id } = JSON.parse(readFileSync(path, 'utf8')); return typeof id === 'string' && id && id.length <= 64 ? id : null; } catch { return null; }
  }
  mine(name: string): Own { return this.lock.run(() => this.open(name)); }
  private open(name: string): Own {
    if (!existsSync(this.path(name))) throw new Problem(`There is no "${name}" in your garage.${HOUSE.some(h => h.id === name) ? ` It is a house robot: copy it with build and "like": "${name}".` : ''} You have: ${this.names().join(', ') || 'nothing yet'}.`);
    const path = this.path(name), r = this.read(path), id = this.idAt(path);
    if (id) return { ...r, id };
    // Put there by hand, or from before robots had ids.
    const own = { ...r, id: randomUUID() };
    this.write(path, own);
    return own;
  }
  /** Any robot by name: a house robot, one of yours, "rival/name" or a file. */
  find(ref: string): Robot {
    const h = HOUSE.find(x => x.id === ref);
    if (h) return { name: h.name, design: h.design, brain: HOUSE_BRAINS[h.id]?.brain ?? null };
    if (ref.startsWith('rival/')) return this.read(join(this.dir, 'rivals', `${slug(ref.slice(6))}.robot.json`));
    if (/[\\/]|\.json$/.test(ref)) return this.read(ref);
    return this.mine(ref);
  }
  private names(sub = '') { return readdirSync(join(this.dir, sub)).filter(f => f.endsWith('.robot.json')).map(f => f.slice(0, -11)); }
  /** Garage robots with this id. More than one if somebody copied a file by hand. */
  private withId(id: string) { return this.names().filter(n => this.idAt(this.path(n)) === id); }
  /** A garage robot that may fight in the ranking under its id. */
  contender(name: string): Own {
    const r = this.mine(name), twins = this.withId(r.id);
    if (twins.length > 1) throw new Problem(`${twins.join(' and ')} have the same id, so the ranking could not tell them apart. Copy one with build and "like", which gives the copy its own id, and delete the file it came from.`);
    return r;
  }
  /** The ids of all robots in the garage. */
  ids(): string[] { return this.names().flatMap(n => this.idAt(this.path(n)) ?? []); }
  private idle(name: string) { if (this.run?.state === 'running' && this.idAt(this.path(name)) === this.run.id) throw new Problem('It is training. Stop that first.'); }
  rename(name: string, to: string) { return this.lock.run(() => this.move(name, to)); }
  private move(name: string, to: string) {
    const r = this.mine(name), as = cleanName(to), from = this.path(name), path = this.path(as);
    this.idle(name);
    if (HOUSE.some(h => h.id === slug(as))) throw new Problem('A house robot has that name. Choose another.');
    if (path !== from && existsSync(path)) throw new Problem(`There already is a "${slug(as)}" in your garage.`);
    renameSync(from, path);
    this.write(path, { ...r, name: as });
    return { renamed: as, id: r.id, file: path };
  }
  saveRival(name: string, f: Fighter): string {
    const s = slug(name) || 'nameless';
    this.write(join(this.dir, 'rivals', `${s}.robot.json`), { name, ...f });
    return `rival/${s}`;
  }

  // ---- building
  private async problems(d: Design): Promise<{ kg: number | null; problems: string[] }> {
    const bad = validateDesign(d);
    if (bad.length) return { kg: null, problems: bad };
    const a = new Arena(await loadPhysics(), d, { kind: 'none' }), m = a.mass();
    a.dispose();
    return { kg: +m.toFixed(2), problems: m > RULES.maxMass ? [`Weighs ${m.toFixed(2)} kg, the limit is ${RULES.maxMass} kg.`] : [] };
  }
  private async legal(r: Robot): Promise<Fighter> {
    const { problems } = await this.problems(r.design);
    if (problems.length) throw new Problem(`${r.name} may not fight: ${problems.join(' ')}`);
    return fitted(r);
  }
  private async describe(r: Robot | Own, path?: string) {
    const s = designStats(r.design), ids = motors(r.design).map(m => m.id), net = r.brain?.net ?? STANDARD_NET;
    return { name: r.name, ...('id' in r && { id: r.id }), cost: `${s.cost} of ${RULES.budget}`, ...await this.problems(r.design), parts: s.parts, motors: ids, net, weights: paramCount(ids.length, net), rounds_trained: r.brain?.generations ?? 0, ...(path && { file: path }) };
  }
  async build(a: { name: string; design?: unknown; like?: string; fresh?: boolean; net?: Partial<Net> }) {
    const { r, path } = this.lock.run(() => this.make(a));
    return this.describe(r, path);
  }
  private make(a: Parameters<Lab['build']>[0]): { r: Own; path: string } {
    const name = cleanName(a.name), path = this.path(name);
    if (HOUSE.some(h => h.id === slug(name))) throw new Problem('A house robot has that name. Choose another.');
    this.idle(name);
    if (a.design && a.like) throw new Problem('Give a design or "like", not both.');
    const old = existsSync(path) ? this.read(path) : null, from = a.like ? this.find(a.like) : old;
    if (!a.design && !from) throw new Problem('A new robot needs a "design", or "like" to copy one.');
    let design = from?.design as Design;
    if (a.design) {
      // The importer drops unknown fields and names what is wrong.
      try { design = importRobot(JSON.stringify({ format: 'servo-sumo-robot', version: 1, name, design: a.design })).design; } catch (e) { throw new Problem((e as Error).message); }
    }
    let net: Net | undefined;
    if (a.net) {
      if (from?.brain && !a.fresh) throw new Problem('A trained brain can\'t change its network. Add "fresh": true to start over.');
      net = { ...STANDARD_NET, ...a.net } as Net;
      const bad = netProblem(net), n = bad ? 0 : paramCount(motors(design).length, net);
      if (bad || n > NET_LIMITS.weights) throw new Problem(bad ?? `That network has ${n} weights, the limit is ${NET_LIMITS.weights}.`);
    }
    let brain: Brain;
    try { brain = from?.brain && !a.fresh ? refitBrain(from.brain, design) : newBrain(motors(design), 1, true, net); } catch (e) { throw new Problem(`${(e as Error).message} Or add "fresh": true to start over with another network.`); }
    const r: Own = { id: this.idAt(path) ?? randomUUID(), name, design, brain };
    this.write(path, r);
    return { r, path };
  }
  async robots() {
    let ranked: Awaited<ReturnType<Online['mine']>>['robots'] | string, rankedId = (_: string): { ranked_id?: string | null } => ({});
    try {
      const { robots, links } = await this.online.mine();
      ranked = robots; rankedId = id => ({ ranked_id: robots.find(r => r.source === (links[id] ?? id))?.id ?? null });
    } catch (e) { ranked = (e as Error).message; }
    return { garage: this.names().map(n => { try { const r = this.mine(n); return { name: r.name, id: r.id, ...rankedId(r.id), rounds_trained: r.brain?.generations ?? 0, cost: designStats(r.design).cost }; } catch (e) { return { name: n, problem: (e as Error).message }; } }), rivals: this.names('rivals').map(n => `rival/${n}`), house: HOUSE.map(h => `${h.id}: ${h.blurb}`), ranked };
  }
  async robot(name: string) { const r = this.find(name); return { ...await this.describe(r, existsSync(this.path(name)) ? this.path(name) : undefined), design: r.design }; }
  async import(file: string, name?: string) {
    const r = this.read(file), as = { ...r, name: name ? cleanName(name) : r.name };
    if (HOUSE.some(h => h.id === slug(as.name))) throw new Problem('A house robot has that name. Give it another.');
    const path = this.path(as.name), own = this.lock.run(() => {
      this.idle(as.name);
      // A brain trained elsewhere comes back to its robot this way, so a robot of that name stays the same one.
      const own: Own = { ...as, id: this.idAt(path) ?? randomUUID() };
      this.write(path, own);
      return own;
    });
    return this.describe(own, path);
  }

  // ---- fighting
  async opponents(refs?: string[]): Promise<(Fighter & { id: string })[]> {
    const ids = refs?.length ? refs : HOUSE.filter(h => HOUSE_BRAINS[h.id]).map(h => h.id);
    return Promise.all(ids.map(async id => ({ id, ...await this.legal(this.find(id)) })));
  }
  async practice(name: string, against?: string[], fights = 10, seed = 1) {
    const me = await this.legal(this.find(name)), mj = await loadPhysics(), total = { won: 0, lost: 0, drawn: 0 }, per: unknown[] = [];
    for (const foe of await this.opponents(against)) {
      const n = { won: 0, lost: 0, drawn: 0 }, how: Record<string, number> = {}, broke: [Record<string, number>, Record<string, number>] = [{}, {}];
      let time = 0;
      // Each of them starts on either side half the time.
      for (const side of [0, 1] as const) {
        const seeds = Array.from({ length: fights }, (_, i) => i).filter(i => i % 2 === side);
        if (!seeds.length) continue;
        const m = new Match(mj, side ? foe : me, side ? me : foe, 0);
        for (const i of seeds) {
          m.reset(seed + i);
          const o = m.run(), k = o.winner === null ? 'drawn' : o.winner === side ? 'won' : 'lost';
          n[k]++; total[k]++; time += o.time;
          const w = `${k} by ${o.reason}`; how[w] = (how[w] ?? 0) + 1;
          for (const b of m.arena.breaks) { const t = broke[b.side === side ? 0 : 1]; t[b.path] = (t[b.path] ?? 0) + 1; }
        }
        m.dispose();
      }
      per.push({ against: foe.id, ...n, how, seconds: +(time / fights).toFixed(1), you_lost_parts: broke[0], they_lost_parts: broke[1] });
      // Lets an MCP client's other requests through.
      await new Promise(ok => setImmediate(ok));
    }
    return { ...total, opponents: per };
  }

  // ---- training
  async train(a: { name: string; lesson?: 'auto' | Drill; rounds?: number; against?: string[]; workers?: number } & Partial<EsOptions>) {
    if (this.run?.state === 'running') throw new Problem(`${this.run.robot} is training. Stop that first, or wait.`);
    // Set at once, so a second request can't slip in while this one reads files.
    const id = slug(a.name), run: Run = { robot: id, lesson: a.lesson ?? 'auto', drill: 'move', round: 0, of: 0, score: null, average: null, seconds: 0, state: 'running' };
    const before = this.run;
    this.run = run; this.halt = false;
    try {
      const robot = this.mine(a.name);
      run.id = robot.id;
      const { design, brain } = await this.legal(robot), rounds = a.rounds ?? 100;
      const lesson = a.lesson ?? (robot.brain?.generations || robot.brain?.version ? 'spar' : 'auto');
      const plan: [Drill, number][] = lesson === 'auto' ? [['move', AUTO_BASICS], ['push', AUTO_BASICS], ['spar', rounds]] : [[lesson, rounds]];
      const sparring = plan.some(p => p[0] === 'spar') ? (await this.opponents(a.against)).map(({ design, brain }) => ({ design, brain })) : [];
      const pool = this.pool = this.makePool(a.workers);
      Object.assign(run, { lesson, drill: plan[0][0], of: plan.reduce((s, p) => s + p[1], 0) });
      this.done = this.drills(run, robot, brain, design, plan, sparring, pool, a);
      return { started: true, ...run, threads: pool.size };
    } catch (e) { this.run = before; throw e; }
  }
  /**
   * Saves what training has learned to the robot it began with, wherever that is by now. Other programs share the garage,
   * so the name may belong to another robot, and the robot may have been changed. `seen`: how it was last found or saved.
   */
  private checkpoint(run: Run, id: string, seen: string, brain: Brain): string { return this.lock.run(() => this.put(run, id, seen, brain)); }
  private put(run: Run, id: string, seen: string, brain: Brain): string {
    const found = this.withId(id);
    if (found.length !== 1) throw new Problem(found.length ? `The training was not saved: ${found.join(' and ')} have the same id.` : 'The training was not saved: the robot is no longer in your garage.');
    const now = this.mine(found[0]);
    // The lock doesn't hold back files moved by hand.
    if (now.id !== id) throw new Problem(`The training was not saved: ${found[0]} is another robot now.`);
    if (state(now) !== seen) throw new Problem(`The training was not saved: ${now.name} was changed meanwhile. Train it again as it is now.`);
    this.write(this.path(found[0]), { ...now, brain });
    run.robot = found[0];
    return state(this.mine(found[0]));
  }
  private async drills(run: Run, robot: Own, brain: Brain, design: Design, plan: [Drill, number][], sparring: Fighter[], pool: WorkerPool, a: Partial<EsOptions>) {
    const from = performance.now(), opt = Object.fromEntries((['pairs', 'episodes', 'sigma', 'lr'] as const).flatMap(k => (a[k] === undefined ? [] : [[k, a[k]]])));
    let work = brain, t: Trainer | null = null, seen = state(robot);
    const keep = () => { if (t?.generation) { work = t.result(); seen = this.checkpoint(run, robot.id, seen, work); } };
    try {
      for (const [drill, n] of plan) {
        if (this.halt) break;
        run.drill = drill; run.average = null;
        await pool.setJob({ design, motorIds: work.motors, net: work.net, drill, sparring: drill === 'spar' ? sparring : [] });
        t = new Trainer(pool, work, Math.floor(Math.random() * 2 ** 31), { ...DRILL_ES[drill], ...opt });
        while (!this.halt && t.generation < n) {
          const p = await t.step();
          run.round++; run.score = +p.score.toFixed(2); run.average = +(run.average === null ? p.score : .85 * run.average + .15 * p.score).toFixed(2);
          run.seconds = Math.round((performance.now() - from) / 1000);
          if (p.generation % 10 === 0) keep();
        }
        keep(); t = null;
      }
      run.state = this.halt ? 'stopped' : 'finished';
    } catch (e) {
      let unsaved: Error | null = null;
      try { keep(); } catch (k) { unsaved = k as Error; }
      // Being stopped makes an error of its own, which is no news. Otherwise the first one says more.
      const error = this.halt ? unsaved : e as Error;
      run.state = error ? 'failed' : 'stopped';
      if (error) run.error = error.message;
    } finally { pool.dispose(); this.pool = null; }
  }
  async training(wait = 0) {
    if (!this.run) return { state: 'none', note: 'Nothing has been trained since this program started.' };
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (wait && this.run.state === 'running') await Promise.race([this.done, new Promise(ok => { timer = setTimeout(ok, wait * 1000); })]);
    clearTimeout(timer);
    return { ...this.run };
  }
  async stop() {
    if (this.run?.state !== 'running') throw new Problem('Nothing is training.');
    this.halt = true; this.pool?.dispose();
    await this.done;
    return { ...this.run };
  }
}
