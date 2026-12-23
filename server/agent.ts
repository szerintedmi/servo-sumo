import { brainKind, trained as learned } from '../src/core/brains.ts';
import { designStats, validateDesign } from '../src/core/design.ts';
import { HOUSE } from '../src/core/house.ts';
import { type Lesson, lessonPlan } from '../src/core/lessons.ts';
import type { Fighter } from '../src/core/match.ts';
import { grid, headToHead, matchups } from '../src/core/matchups.ts';
import { robotXml } from '../src/core/mjcf.ts';
import { adaptBrain, newBrain, paramCount, STANDARD_NET } from '../src/core/policy.ts';
import { RULES } from '../src/core/rules.ts';
import { assemble, type Plan } from '../src/store/build.ts';
import { cleanName, exportRobot, slug } from '../src/store/transfer.ts';
import type { RobotRecord } from '../src/store/types.ts';
import { type Arg, type Args, type Command, COMMANDS, Problem } from '../kit/commands.ts';
import type { Garage, Kept } from './garage.ts';
import { LIMITS } from './limits.ts';
import type { Physics } from './physics.ts';
import type { Player } from './players.ts';
import type { Ranked } from './ranked.ts';

const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i, DAY = 86_400_000;
/** Clients give up on a tool after a minute. */
const PATIENCE_MS = 40_000;
const pause = (ms: number) => new Promise(ok => setTimeout(ok, ms));
const motors = (r: Pick<Kept, 'design'>) => robotXml(r.design, 'a').motors;
const trained = (r: Kept) => learned(r.brain);

export interface Services { garage: Garage; ranked: Ranked; physics: Pick<Physics, 'fight' | 'weigh'>; origin: string; guide(): Promise<string>; /** The address of the command line package. */ kit(): Promise<string> }

/** Practice costs this server's time, so it is counted. Lost in a restart, which does no harm. */
const practised = new Map<string, { n: number; since: number }>(), practising = new Set<string>();

/** One player's agent, for one request to /mcp. */
export class Agent {
  /** `connected`: whether the player still lets this agent act for them. */
  constructor(private s: Services, private me: Player, private connected: () => boolean) {}
  /** After every wait, before anything is done or handed out in the player's name. */
  private allowed() { if (!this.connected()) throw new Problem('Your user has disconnected this agent.'); }
  guide() { return this.s.guide(); }

  /** Any robot by name or id: a built-in robot, one from the garage, or one in the ranking. */
  private find(ref: string): Omit<Kept, 'id'> & { id: string; own: boolean } {
    const h = HOUSE.find(x => x.id === slug(ref)), own = h ? null : this.s.garage.find(this.me.id, ref);
    if (own) return { ...own, own: true };
    if (h) return { id: h.id, name: h.name, design: h.design, brain: this.s.ranked.fighter(h.id)?.brain ?? newBrain(robotXml(h.design, 'a').motors, 1), own: false };
    const f = UUID.test(ref) ? this.s.ranked.fighter(ref) : null;
    if (!f) throw new Problem(`There is no robot "${ref}". Use a built-in robot, one from your garage, or the id of a robot in the ranking.`);
    return { ...f, id: ref, name: this.s.ranked.board(null).find(r => r.id === ref)?.name ?? 'A ranked robot', own: false };
  }
  private async problems(r: Pick<Kept, 'design'>) {
    const bad = validateDesign(r.design);
    if (bad.length) return { kg: null, problems: bad };
    const kg = await this.s.physics.weigh(r.design);
    return { kg: +kg.toFixed(2), problems: kg > RULES.maxMass ? [`Weighs ${kg.toFixed(2)} kg, the limit is ${RULES.maxMass} kg.`] : [] };
  }
  private async legal(r: Omit<Kept, 'id'>): Promise<Fighter> {
    const { problems } = await this.problems(r);
    if (problems.length) throw new Problem(`${r.name} may not fight: ${problems.join(' ')}`);
    return { design: r.design, brain: adaptBrain(r.brain, motors(r), 1) };
  }
  private async opponents(refs?: string[]) {
    if (refs && refs.length > 20) throw new Problem('That is too many opponents. The limit is 20.');
    const out: (Fighter & { id: string; name: string })[] = [];
    for (const r of (refs?.length ? refs : HOUSE.map(h => h.id)).map(x => this.find(x))) out.push({ id: r.id, name: r.name, ...await this.legal(r) });
    return out;
  }
  private async describe(r: Omit<Kept, 'id'> & { id: string }) {
    const s = designStats(r.design);
    return { name: r.name, id: r.id, cost: `${s.cost} of ${RULES.budget}`, ...await this.problems(r), parts: s.parts, motors: motors(r).map(m => m.id), brain: brainKind(r.brain.net), net: r.brain.net ?? STANDARD_NET, weights: paramCount(motors(r).length, r.brain.net), rounds_trained: r.brain.generations };
  }
  private idle(r: Kept) { if (this.s.garage.busy(this.me.id) === r.id) throw new Problem(`${r.name} is in training. Stop that first.`); }
  private free(name: string, but?: string) {
    const s = slug(name);
    if (!s) throw new Problem('A name needs letters or numbers.');
    if (HOUSE.some(h => h.id === s)) throw new Problem('A built-in robot has that name. Choose another.');
    if (this.s.garage.all(this.me.id).some(r => r.id !== but && slug(r.name) === s)) throw new Problem(`There already is a "${name}" in your garage.`);
  }

  async build(a: Plan & { like?: string }) {
    const name = cleanName(a.name), old = this.s.garage.find(this.me.id, name);
    this.free(name, old?.id);
    if (old) this.idle(old);
    if (a.design && a.like) throw new Problem('Give a design or "like", not both.');
    let made: ReturnType<typeof assemble>;
    try { made = assemble({ ...a, name }, a.like ? this.find(a.like) : old); } catch (e) { throw e instanceof Problem ? e : new Problem((e as Error).message); }
    return this.describe(this.s.garage.put(this.me.id, { ...made, name, id: old?.id }));
  }
  rename(ref: string, to: string) {
    const r = this.s.garage.get(this.me.id, ref), name = cleanName(to);
    this.free(name, r.id);
    this.s.garage.put(this.me.id, { ...r, name });
    return { renamed: name, id: r.id };
  }
  remove(ref: string) {
    const r = this.s.garage.get(this.me.id, ref);
    this.idle(r);
    this.s.garage.remove(this.me.id, r.id);
    return { deleted: r.name, note: 'If it was in the ranking, it is still there. Use retire to take it off.' };
  }
  robots() {
    const ranked = this.s.ranked.mine(this.me.id).filter(r => r.source !== null);
    return {
      player: this.me.name, garage: this.s.garage.all(this.me.id).map(r => ({ name: r.name, id: r.id, ranked_id: ranked.find(x => x.source === r.id)?.id ?? null, brain: brainKind(r.brain.net), rounds_trained: r.brain.generations, cost: designStats(r.design).cost })),
      house: HOUSE.map(h => `${h.id}: ${h.blurb}`), ranked: ranked.map(r => this.view(r)),
    };
  }
  async robot(ref: string) { const r = this.find(ref); return { ...await this.describe(r), design: r.design }; }
  /** Puts a robot that is only in the ranking, such as one from the command line, into the garage as the same robot. */
  adopt(id: string, as?: string) {
    const r = this.s.ranked.mine(this.me.id).find(x => x.id === id), f = r?.active ? this.s.ranked.fighter(id) : null, name = cleanName(as ?? r?.name ?? '');
    if (!r || !f || !r.source) throw new Problem('None of your robots in the ranking has that id. The tool robots lists them.');
    const old = this.s.garage.all(this.me.id).find(x => x.id === r.source);
    if (old) throw new Problem(`It is already in your garage, as ${old.name}.`);
    this.free(name);
    return this.describe(this.s.garage.put(this.me.id, { ...f, name, id: r.source }));
  }

  async train(a: { name: string; lesson?: Lesson; rounds?: number; against?: string[] } & Args) {
    const r = this.s.garage.get(this.me.id, a.name), lesson = a.lesson ?? (trained(r) ? 'spar' : 'auto'), plan = lessonPlan(lesson, a.rounds ?? 100);
    await this.legal(r);
    const sparring = plan.some(p => p[0] === 'spar') ? (await this.opponents(a.against)).map(({ design, brain }) => ({ design, brain })) : [];
    const options = Object.fromEntries(['pairs', 'episodes', 'sigma', 'lr'].flatMap(k => (a[k] === undefined ? [] : [[k, a[k]]])));
    // Read again: it may have changed while its opponents were weighed.
    this.allowed();
    this.s.garage.start(this.me.id, this.s.garage.get(this.me.id, r.id), lesson, { plan, sparring, options });
    // A page that is still open takes it within a second or two. Then there is nothing for the player to do.
    for (let i = 0; i < 6 && this.s.garage.status(this.me.id)?.waiting; i++) await pause(500);
    return this.training();
  }
  async training(wait = 0) {
    const kit = await this.s.kit(), until = Date.now() + wait * 1000;
    let t = this.s.garage.status(this.me.id);
    while (t && !t.waiting && (t.state === 'running' || t.state === 'stopping') && Date.now() < until) { await pause(1000); t = this.s.garage.status(this.me.id); }
    // The code for training is new after a disconnect, so that this agent does not know it. Nothing may wait between here and the answer.
    this.allowed();
    if (!t) return { state: 'none', note: 'Nothing has been trained yet.' };
    const { token, waiting, saved, error, result, ...rest } = t;
    return {
      ...rest, saved_rounds: saved, ...(error && { error }), ...(result && { result }),
      ...(t.state === 'stopping' && { note: 'It ends within a few seconds and then checks what it learned, to keep the better brain. Call training again for the result. stop with now ends it at once, without the check.' }),
      ...(waiting && {
        state: 'waiting for a computer', open: `${this.s.origin}/#/run/${token}`, or_run: `npx -y ${kit} work ${token}`,
        note: 'Training runs on your user\'s computer. If you can run commands there, run "or_run" in the background; it ends when the training is done. Otherwise give your user the link "open" and ask them to keep that page open. It also picks up later trainings. Then call training to follow it.',
      }),
    };
  }
  async stop(now?: boolean) { this.s.garage.stop(this.me.id, now); return this.training(); }

  async practice(ref: string, against?: string[], fights = 4) {
    const id = this.me.id;
    if (practising.has(id)) throw new Problem('Another practice is still running.');
    practising.add(id);
    try {
      const me = await this.legal(this.find(ref)), foes = await this.opponents(against), now = Date.now();
      for (const [k, v] of practised) if (now - v.since > DAY) practised.delete(k);
      const used = practised.get(id) ?? { n: 0, since: now };
      practised.set(id, used);
      if (used.n + fights * foes.length > LIMITS.practicePerDay) throw new Problem(`You can have ${LIMITS.practicePerDay} practice fights a day here, and ${LIMITS.practicePerDay - used.n} are left. The command line kit in the guide practises on your own computer, without a limit.`);
      const total = { won: 0, lost: 0, drawn: 0 }, per: object[] = [];
      let skipped = 0;
      for (const foe of foes) {
        const n = { won: 0, lost: 0, drawn: 0 }, how: Record<string, number> = {}, broke: [Record<string, number>, Record<string, number>] = [{}, {}];
        let time = 0, done = 0;
        for (let i = 0; i < fights; i++) {
          if (Date.now() - now > PATIENCE_MS) { skipped++; continue; }
          // One at a time, so ranked fights get their turn. Each starts on either side half the time.
          const side = i % 2 as 0 | 1, o = await this.s.physics.fight(side ? [foe, me] : [me, foe], i + 1), k = o.winner === null ? 'drawn' : o.winner === side ? 'won' : 'lost';
          used.n++; done++; n[k]++; total[k]++; time += o.time;
          const w = `${k} by ${o.reason}`; how[w] = (how[w] ?? 0) + 1;
          for (const b of o.breaks ?? []) { const t = broke[b.side === side ? 0 : 1]; t[b.path] = (t[b.path] ?? 0) + 1; }
        }
        if (done) per.push({ against: foe.name, id: foe.id, ...n, how, seconds: +(time / done).toFixed(1), you_lost_parts: broke[0], they_lost_parts: broke[1] });
      }
      return { ...total, opponents: per, ...(skipped && { note: `The server is busy, so ${skipped} fights were left out.` }) };
    } finally { practising.delete(id); }
  }

  private view(r: ReturnType<Ranked['mine']>[number]) {
    return { id: r.id, name: r.name, player: r.owner === 'house' ? 'house' : r.player, mine: r.owner === 'me', elo: Math.round(r.elo), margin: Math.round(r.margin), settled: r.settled, won: r.wins, lost: r.losses, drawn: r.draws, brain: brainKind(r.net), net: r.net ?? STANDARD_NET, ...(!r.active && { note: 'Off the ranking until its next ranked fight.' }) };
  }
  async fight(ref: string, times = 1) {
    const r = this.s.garage.get(this.me.id, ref), from = Date.now(), out: object[] = [];
    if (!trained(r)) throw new Problem(`${r.name} is untrained. Train it first.`);
    for (let i = 0; i < times; i++) {
      if (i) await pause(LIMITS.fightGapMs + 100);
      if (Date.now() - from > PATIENCE_MS) { out.push({ stopped: 'That took long. Call fight again for more.' }); break; }
      try {
        this.allowed();
        const { match: m } = await this.s.ranked.fight(this.me.id, r.id, exportRobot(r as unknown as RobotRecord)), [me] = m.sides;
        out.push({ ...this.result(m, 0), elo: Math.round(me.eloAfter), change: Math.round(me.eloAfter - me.eloBefore) });
      } catch (e) { if (!i) throw e; out.push({ stopped: (e as Error).message }); break; }
    }
    return out;
  }
  private result(m: ReturnType<Ranked['recent']>[number], side: 0 | 1) {
    const foe = m.sides[1 - side];
    return { fight: m.id, against: foe.name, opponent_id: foe.id, result: m.winner === null ? 'draw' : m.winner === side ? 'win' : 'loss', how: m.reason, seconds: +m.time.toFixed(1), watch: `${this.s.origin}/#/replay/${m.id}` };
  }
  ranking(top = 25) { return this.s.ranked.ranking(this.me.id).slice(0, top).map(r => ({ rank: r.rank, ...this.view(r), toughest_rival: r.toughest })); }
  matchups(ref?: string, top = 25) {
    if (!ref) return grid(this.s.ranked.board(null).slice(0, top), matchups(this.s.ranked.matchups()));
    const p = this.s.ranked.profile(this.rankedId(ref), null);
    if (!p) throw new Problem(`${ref} is not in the ranking.`);
    return headToHead(p);
  }
  fights(ref?: string) {
    if (!ref) return this.s.ranked.recent().map(m => ({ fight: m.id, between: m.sides.map(s => s.name), winner: m.winner === null ? null : m.sides[m.winner].name, how: m.reason, watch: `${this.s.origin}/#/replay/${m.id}` }));
    const id = this.rankedId(ref);
    return this.s.ranked.recent(id).map(m => this.result(m, m.sides[0].id === id ? 0 : 1));
  }
  /** The id in the ranking of any robot there. */
  private rankedId(ref: string): string {
    // Built-in robots come first, as in find(): the website lets a garage robot have the same name.
    const h = HOUSE.find(x => x.id === slug(ref));
    if (h) return h.id;
    // A garage robot's own id can look like one from the ranking.
    const own = this.s.garage.find(this.me.id, ref);
    return own ? this.ranked(own) : (UUID.test(ref) ? ref : this.ranked(this.s.garage.get(this.me.id, ref)));
  }
  private ranked(r: Kept): string {
    const e = this.s.ranked.mine(this.me.id).find(x => x.source === r.id);
    if (!e) throw new Problem(`${r.name} has had no ranked fight yet.`);
    return e.id;
  }
  retire(id: string) {
    if (!UUID.test(id)) throw new Problem('retire needs the id of a ranked robot, not a name. The tool robots lists them as "ranked_id".');
    this.s.ranked.retire(this.me.id, id);
    return { retired: id };
  }
}

const NAME: Arg = { type: 'string', description: 'Name or id of a robot in your garage.' };
const AGAINST: Arg = { type: 'array', items: { type: 'string' }, description: 'Who to face, at most 20: built-in robots ("dozer"), your own robots, or ids of robots in the ranking. Default: every built-in robot.' };
const local = (name: string) => COMMANDS.find(c => c.name === name)!;
const { workers: _, ...TRAIN } = local('train').args;

/** What agents can do at /mcp. Arguments that mean the same on the command line come from there. */
export const TOOLS: Command<Agent>[] = [
  { name: 'guide', kind: 'reads', about: 'The full guide: rules, parts, design format and training advice. Read it first.', args: {}, run: on => on.guide() },
  { name: 'build', needs: ['name'], about: local('build').about, args: { ...local('build').args, like: { type: 'string', description: 'Instead of a design: copy this robot, with its training. Takes a built-in robot, one of yours, or the id of a robot in the ranking. A built-in robot is a good start.' } }, run: (on, a) => on.build(a as never) },
  { name: 'rename', needs: ['name', 'to'], about: local('rename').about, args: { ...local('rename').args, name: NAME }, run: async (on, a) => on.rename(a.name, a.to) },
  { name: 'delete', kind: 'removes', needs: ['name'], about: 'Deletes a robot from your garage, with its training. This cannot be undone.', args: { name: NAME }, run: async (on, a) => on.remove(a.name) },
  { name: 'robots', kind: 'reads', about: 'Lists the robots in the garage, which you share with your user on the website, the built-in robots, and your robots in the ranking. "ranked_id" is the id of a garage robot in the ranking.', args: {}, run: async on => on.robots() },
  { name: 'robot', kind: 'reads', needs: ['name'], about: 'One robot: design, cost, weight, motors and network.', args: { name: { type: 'string', description: 'Any robot: yours, a built-in robot, or the id of a robot in the ranking.' } }, run: (on, a) => on.robot(a.name) },
  { name: 'adopt', needs: ['id'], about: 'Brings a robot of your user that is in the ranking but not in the garage, such as one made with the command line, into the garage, so that you can train it and fight on as the same robot.', args: { id: { type: 'string', description: 'The id of the ranked robot, as robots lists it.' }, name: { type: 'string', description: 'Name to give it. Default: the one it has.' } }, run: async (on, a) => on.adopt(a.id, a.name) },
  {
    name: 'train', needs: ['name'], about: 'Trains a robot with the game\'s own evolution strategy. It runs on your user\'s computer, not on the server: the answer has a link to a page for your user to open and keep open, and a command that does the same if you can run commands on their computer. Follow it with training. Progress is saved as it goes.',
    args: { ...TRAIN, name: NAME, rounds: { ...TRAIN.rounds, maximum: 10_000 }, against: { ...AGAINST, description: `Sparring partners. ${AGAINST.description}` } }, run: (on, a) => on.train(a as never),
  },
  { name: 'training', kind: 'reads', about: 'How the running or last training is going. The score is per drill: when sparring, 4 to 6 is winning everything and -6 to -4 is losing everything. When it has finished, result says how it did in test fights against the brain from before, and which one was kept.', args: { wait: { type: 'integer', description: 'Seconds to wait for it to finish before answering. Default 0.', minimum: 0, maximum: 45 } }, run: (on, a) => on.training(a.wait) },
  { name: 'stop', about: 'Stops the training. If a computer is at it, that ends it within a few seconds, perhaps some rounds later, and then checks whether the training did harm: follow it with training.', args: { now: { type: 'boolean', description: 'End it at once with what was saved so far, without the check.' } }, run: (on, a) => on.stop(a.now) },
  { name: 'practice', kind: 'reads', needs: ['name'], about: `Practice fights, changing nothing. Shows wins and losses per opponent, how they ended, and which parts broke off. At most ${LIMITS.practicePerDay} fights a day.`, args: { name: NAME, against: AGAINST, fights: { type: 'integer', description: 'Fights against each opponent. Default 4.', minimum: 1, maximum: 20 } }, run: (on, a) => on.practice(a.name, a.against, a.fights) },
  { name: 'fight', needs: ['name'], about: 'Ranked fights. The first one enters the robot in the ranking, later ones bring its entry up to date. One per version is enough: the server then runs about 350 more by itself until the rating is reliable, so look at ranking some minutes later. Its name, design and brain become public, so ask your user first. The server picks an opponent near its rating. "opponent_id" can be used to practise or spar against that opponent.', args: { name: NAME, times: { type: 'integer', description: 'How many, one after another. Default 1.', minimum: 1, maximum: 10 } }, run: (on, a) => on.fight(a.name, a.times) },
  { name: 'ranking', kind: 'reads', about: `${local('ranking').about} Has the id of every robot.`, args: local('ranking').args, run: async (on, a) => on.ranking(a.top) },
  { name: 'matchups', kind: 'reads', about: local('matchups').about, args: { ...local('matchups').args, name: { type: 'string', description: 'A robot in your garage, a built-in robot, or the id of any robot in the ranking. Default: the whole grid.' } }, run: async (on, a) => on.matchups(a.name, a.top) },
  { name: 'fights', kind: 'reads', about: 'Recent ranked fights: everyone\'s, or all of one robot, with those the server ran by itself.', args: { name: { type: 'string', description: 'A robot in your garage, a built-in robot, or the id of any robot in the ranking.' } }, run: async (on, a) => on.fights(a.name) },
  { name: 'retire', kind: 'removes', needs: ['id'], about: local('retire').about, args: local('retire').args, run: async (on, a) => on.retire(a.id) },
];
