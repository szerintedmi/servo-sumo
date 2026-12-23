import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brainKind } from '../src/core/brains.ts';
import { HOUSE } from '../src/core/house.ts';
import { grid, headToHead, matchups, type Results } from '../src/core/matchups.ts';
import { STANDARD_NET } from '../src/core/policy.ts';
import { cleanName } from '../src/store/transfer.ts';
import type { OnlineFight, OnlineRobot, Profile, RankedRobot } from '../src/ui/online.ts';
import { Problem } from './commands.ts';
import { type Lab, type Own, slug } from './lab.ts';
import { type Login, login, openPage } from './login.ts';

/** Filled in when the server packs the kit. From source, it plays on a local server. */
export const BUILD: { server: string; game: string | null } = process.env.SERVO_SUMO_BUILD ? JSON.parse(process.env.SERVO_SUMO_BUILD) : { server: 'http://localhost:8790', game: null };
export const SERVER = (process.env.SERVO_SUMO_URL || BUILD.server).replace(/\/$/, '');
const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;
/** By server and player: which garage robots, by their id, go on with a ranked robot that has another source. */
type Links = Record<string, Record<string, Record<string, string>>>;
interface Account { key?: string }
interface Joined { player: { name: string }; key: string }
type Ready = { /** Already registered, under this name. */ known: string } | { login: Login<Joined>; opened: boolean };
interface Attempt { ready: Promise<Ready>; stop(why: string): void }

/** The ranking server. The key is sent nowhere else. */
export class Online {
  private file: string; private linkFile: string; private lab: Lab;
  constructor(lab: Lab, dir: string) { this.lab = lab; this.file = join(dir, 'account.json'); this.linkFile = join(dir, 'links.json'); }

  private accounts(): Record<string, Account> { return existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : {}; }
  private get account(): Account { return this.accounts()[SERVER] ?? {}; }
  private save(a: Account) {
    this.lab.lock.run(() => { writeFileSync(`${this.file}.tmp`, JSON.stringify({ ...this.accounts(), [SERVER]: a }, null, 2), { mode: 0o600 }); renameSync(`${this.file}.tmp`, this.file); });
  }
  private get key() { return process.env.SERVO_SUMO_KEY || this.account.key; }

  private async get(path: string): Promise<Response> {
    try { return await fetch(`${SERVER}${path}`, { signal: AbortSignal.timeout(30_000) }); } catch { throw new Problem(`${SERVER} cannot be reached.`); }
  }
  private async call<T>(method: string, path: string, body?: unknown, key = this.key): Promise<T> {
    if (!key && method !== 'GET') throw new Problem('Join the ranking first, with register.');
    let r: Response;
    try {
      r = await fetch(`${SERVER}/api/${path}`, { method, signal: AbortSignal.timeout(60_000), headers: { ...(key && { authorization: `Bearer ${key}` }), 'content-type': 'application/json' }, ...(body !== undefined && { body: JSON.stringify(body) }) });
    } catch { throw new Problem(`${SERVER} cannot be reached.`); }
    const v = await r.json().catch(() => ({})) as { error?: string };
    if (!r.ok) throw Object.assign(new Problem(v.error ?? `The server answered ${r.status}.`), { status: r.status });
    return v as T;
  }
  /** Training for another version of the physics would be wasted, so say so before it is. */
  private async sameGame() {
    if (!BUILD.game) return;
    const { game } = await (await this.get('/healthz')).json() as { game: string };
    if (game !== BUILD.game) throw new Problem(`The game has been updated since this kit was made. Get the new kit: its address is in ${SERVER}/agents.md. If your robots no longer fit, build them again with "fresh": true.`);
  }

  async guide() { const r = await this.get('/agents.md'); if (!r.ok) throw new Problem(`${SERVER} has no guide.`); return r.text(); }

  /** Replaced by tests. */
  openPage = openPage;
  /** How long to wait for the player before saying so, in ms. */
  patience = 45_000;
  /** The browser login under way. It exists from the first moment, so whatever is registered next can call it off. */
  private pending?: Attempt;
  /** Saves a new account, unless another one was saved since `was` was read, by this program or another. */
  private saveOver(was: string | undefined, key: string) {
    // The same key twice, as when a client asks again, is no conflict.
    this.lab.lock.run(() => { if (this.account.key === key) return; this.unchanged(was); this.save({ key }); });
  }
  private unchanged(was: string | undefined) { if (this.account.key !== was) throw new Problem('Another account was registered meanwhile, and it stays. This one was not saved.'); }
  /** Who is registered. Not whoever was when the question was sent. */
  private async registered(): Promise<string> {
    const key = this.key, { player } = await this.call<Pick<Joined, 'player'>>('GET', 'me', undefined, key);
    if (this.key !== key) throw new Problem('Another account was registered meanwhile. Use register again to see which.');
    return player.name;
  }
  private begin(): Attempt {
    const was = this.account.key;
    let off = '', running: Login<Joined> | undefined;
    const still = () => { if (off) throw new Problem(off); };
    const ready = (async (): Promise<Ready> => {
      if (this.key) {
        try { const known = await this.registered(); still(); return { known }; } catch (e) {
          if ((e as { status?: number }).status !== 401) throw e;
          if (process.env.SERVO_SUMO_KEY) throw new Problem('The key in the environment variable SERVO_SUMO_KEY is not valid any more. Remove or change it first.');
        }
      }
      await this.get('/healthz');
      still(); this.unchanged(was);
      // Looks before the exchange too, because that already replaces the key the player's agent had.
      const l = await login<Joined>(SERVER, (code, verifier) => { this.unchanged(was); return this.call('POST', 'token', { code, verifier }, 'none'); }, r => this.saveOver(was, r.key));
      if (off) l.stop(off);
      still();
      running = l;
      // Not console.error: Bun may color that, and the color codes stick to the link.
      process.stderr.write(`Allow it in your browser: ${l.url}\n`);
      return { login: l, opened: await this.openPage(l.url) };
    })();
    // Called off, it may fail while nobody is waiting.
    ready.catch(() => {});
    return { ready, stop: why => { off = why; running?.stop(why); } };
  }
  /** Asks the player in their browser. Answers "waiting" when that takes long; the next call goes on waiting. */
  private async connect() {
    const fresh = !this.pending, pending = this.pending ??= this.begin(), over = () => { if (this.pending === pending) this.pending = undefined; };
    let timer: NodeJS.Timeout | undefined;
    try {
      const l = await pending.ready;
      if ('known' in l) { over(); return { player: l.known, note: 'You were already registered.' }; }
      const wait = new Promise<null>(ok => { timer = setTimeout(ok, fresh && !l.opened ? 0 : this.patience, null); });
      const r = await Promise.race([l.login.done, wait]);
      if (!r) return { state: 'waiting', open: l.login.url, note: `${l.opened ? 'Your user has to allow it in the browser page that opened.' : 'No browser could be opened.'} Give them this link, which works only on this computer, then call register again to go on waiting. If they are on another computer, they can make a key in the garage on the website instead, under Connect your agent.` };
      over();
      return { player: r.player.name, note: `The key is in ${this.file}.` };
    } catch (e) { over(); throw e; } finally { clearTimeout(timer); }
  }

  async register(name?: string, key?: string) {
    if (!name && !key) return this.connect();
    // Allowed later, it would replace the account chosen now.
    this.pending?.stop('Another registration was started instead.');
    this.pending = undefined;
    const env = process.env.SERVO_SUMO_KEY, was = this.account.key;
    if (key) {
      // The variable wins over the saved key, so everything after this would still play as somebody else.
      if (env && env !== key) throw new Problem('The environment variable SERVO_SUMO_KEY holds another key, which is the one in use. Remove or change it first.');
      const { player } = await this.call<{ player: { name: string } }>('GET', 'me', undefined, key);
      this.saveOver(was, key);
      return { player: player.name };
    }
    if (this.key) throw new Problem(`You are already registered, as ${await this.registered()}${env ? ' (the key in SERVO_SUMO_KEY)' : ''}.`);
    const r = await this.call<{ player: { name: string }; key: string }>('POST', 'agents', { name: name! }, 'none');
    this.saveOver(was, r.key);
    return { player: r.player.name, note: `The key is in ${this.file}. Without it these robots can't be managed.` };
  }

  private view = (r: OnlineRobot) => ({ id: r.id, name: r.name, player: r.owner === 'house' ? 'house' : r.player, mine: r.owner === 'me', ...(r.source && { source: r.source }), elo: Math.round(r.elo), margin: Math.round(r.margin), settled: r.settled, won: r.wins, lost: r.losses, drawn: r.draws, brain: brainKind(r.net), net: r.net ?? STANDARD_NET, ...(!r.active && { note: 'Off the ranking until its next ranked fight.' }) });
  /** The player's ranked robots, and the links of this account. */
  async mine() {
    const key = this.key;
    if (!key) return { robots: [], links: {} };
    const [entries, links] = await Promise.all([this.entries(key), this.linked(key)]);
    return { robots: entries.map(this.view), links };
  }
  async ranking(top = 25) { return (await this.call<RankedRobot[]>('GET', 'board?toughest=1')).slice(0, top).map(r => ({ rank: r.rank, ...this.view(r), toughest_rival: r.toughest ?? null })); }
  async matchups(name?: string, top = 25) {
    if (!name) {
      const [board, met] = await Promise.all([this.call<RankedRobot[]>('GET', 'board'), this.call<Results>('GET', 'matchups')]);
      return grid(board.slice(0, top), matchups(met));
    }
    const id = UUID.test(name) ? name : HOUSE.find(h => h.id === slug(name))?.id ?? this.named(name, await this.entries()).id;
    return headToHead(await this.call<Profile>('GET', `profile/${encodeURIComponent(id)}`));
  }

  private links(): Links { return existsSync(this.linkFile) ? JSON.parse(readFileSync(this.linkFile, 'utf8')) : {}; }
  private async player(key: string) { return (await this.call<{ player: { id: string } }>('GET', 'me', undefined, key)).player.id; }
  private async linked(key: string): Promise<Record<string, string>> { return this.links()[SERVER] ? this.links()[SERVER][await this.player(key)] ?? {} : {}; }
  /** The player's ranked robots. One without a source is only kept for its old fights. */
  private async entries(key = this.key) { return (await this.call<OnlineRobot[]>('GET', 'robots', undefined, key)).filter(r => r.source !== null); }
  /** The one robot an id or a name means. Only for looking: names change and repeat, so whatever changes a robot takes its id. */
  private named(name: string, all: OnlineRobot[]): OnlineRobot {
    for (const same of [(r: OnlineRobot) => r.id === name, (r: OnlineRobot) => r.name === cleanName(name), (r: OnlineRobot) => slug(r.name) === slug(name)]) {
      const hits = all.filter(same);
      if (hits.length > 1) throw new Problem(`"${name}" could be any of these ranked robots: ${hits.map(r => `${r.name} (${r.id})`).join(', ')}. Use the id.`);
      if (hits.length) return hits[0];
    }
    throw new Problem(`${name} is not in the ranking.`);
  }
  /**
   * The server knows the robot by its own id, or by the one this account linked it to. So it never enters twice, whatever
   * it or others are called.
   * All fights are for the account that was registered when they were asked for.
   */
  async fight(name: string, times = 1) {
    const key = this.key, r = this.lab.contender(name);
    if (!r.brain?.generations && !r.brain?.version) throw new Problem(`${r.name} is untrained. Train it first, or import a brain with "version": 1.`);
    if (!key) throw new Problem('Join the ranking first, with register.');
    await this.sameGame();
    const path = `robots/${encodeURIComponent((await this.linked(key))[r.id] ?? r.id)}/fight`, robot = this.lab.file(r), out: unknown[] = [];
    for (let i = 0; i < times; i++) {
      // The server wants 3 s between fights.
      if (i) await new Promise(ok => setTimeout(ok, 3200));
      try {
        if (this.key !== key) throw new Problem('Another account was registered meanwhile, so no more fights were started. Ask again to fight for that one.');
        const f = await this.call<OnlineFight>('POST', path, { robot }, key), [me, foe] = f.match.sides;
        const rival = f.data && !HOUSE.some(h => h.id === foe.id) ? this.lab.saveRival(foe.name, f.data.fighters[1]) : undefined;
        out.push({ ...this.result(f.match, 0), elo: Math.round(me.eloAfter), change: Math.round(me.eloAfter - me.eloBefore), ...(rival && { rival }) });
      } catch (e) { if (!i) throw e; out.push({ stopped: (e as Error).message }); break; }
    }
    return out;
  }
  private result(m: OnlineFight['match'], side: 0 | 1) {
    return { fight: m.id, against: m.sides[1 - side].name, result: m.winner === null ? 'draw' : m.winner === side ? 'win' : 'loss', how: m.reason, seconds: +m.time.toFixed(1), watch: `${SERVER}/#/replay/${m.id}` };
  }
  async fights(name?: string) {
    const key = this.key, id = name && this.named(name, await this.entries(key)).id, all = await this.call<OnlineFight['match'][]>('GET', id ? `fights?robot=${encodeURIComponent(id)}` : 'fights', undefined, key);
    return all.map(m => (id ? this.result(m, m.sides[0].id === id ? 0 : 1) : { fight: m.id, between: m.sides.map(s => s.name), winner: m.winner === null ? null : m.sides[m.winner].name, how: m.reason, watch: `${SERVER}/#/replay/${m.id}` }));
  }
  async scout(fight: string) {
    const f = await this.call<OnlineFight>('GET', `fights/${encodeURIComponent(fight)}`), data = f.data;
    if (!data) throw new Problem('That fight is from an older version of the game.');
    return { saved: f.match.sides.map((s, i) => this.lab.saveRival(s.name, data.fighters[i])) };
  }
  async retire(id: string) {
    if (!UUID.test(id)) throw new Problem('retire needs the id of a ranked robot, not a name. The command robots lists them as "ranked_id".');
    await this.call('DELETE', `robots/${id}`);
    return { retired: id };
  }
  /** Makes a garage robot continue one that is already ranked, such as one from the website. For this account only. */
  async link(name: string, id: string) {
    // Both could change while the server answers: the name may go to another robot, and another account may be registered.
    const key = this.key, robot = this.lab.contender(name);
    if (!key) throw new Problem('Join the ranking first, with register.');
    const [player, entries] = await Promise.all([this.player(key), this.entries(key)]), r = entries.find(x => x.id === id);
    if (!r) throw new Problem('None of your ranked robots has that id. The command robots lists them.');
    if (this.key !== key) throw new Problem('Another account was registered meanwhile, so nothing was linked.');
    return this.lab.lock.run(() => this.tie(robot, player, r));
  }
  private tie(robot: Own, player: string, r: OnlineRobot) {
    const all = this.links(), links = all[SERVER]?.[player] ?? {}, ids = this.lab.ids();
    if (!ids.includes(robot.id)) throw new Problem(`${robot.name} is no longer in your garage, so nothing was linked.`);
    if (ids.some(x => x !== robot.id && (links[x] ?? x) === r.source)) throw new Problem('Another robot in your garage already is that ranked robot.');
    const text = JSON.stringify({ ...all, [SERVER]: { ...all[SERVER], [player]: { ...links, [robot.id]: r.source } } }, null, 2);
    writeFileSync(`${this.linkFile}.tmp`, text); renameSync(`${this.linkFile}.tmp`, this.linkFile);
    return { linked: robot.name, to: this.view(r) };
  }
}
