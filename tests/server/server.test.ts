import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import type { Outcome } from '../../src/core/arena.ts';
import { HOUSE } from '../../src/core/house.ts';
import { Match } from '../../src/core/match.ts';
import { loadPhysics } from '../../src/core/physics.ts';
import { createApp } from '../../server/app.ts';
import { openDb } from '../../server/db.ts';
import { gameVersion } from '../../server/game-version.ts';
import { Busy, Physics } from '../../server/physics.ts';
import { LIMITS } from '../../server/limits.ts';
import { Players } from '../../server/players.ts';
import { Ranked } from '../../server/ranked.ts';

const ORIGIN = 'https://sumo.test', house = JSON.parse(readFileSync('public/house-brains.json', 'utf8')).robots;
const trained = HOUSE.filter(h => house[h.id]?.brain), [one] = trained;
const file = (name = 'Bot') => ({ format: 'servo-sumo-robot', version: 1, name, design: one.design, brain: house[one.id].brain });
const real = new Physics();
afterAll(() => real.stop());

let db: Database, ranked: Ranked, app: (r: Request) => Promise<Response>, result: Outcome, people: Record<string, unknown>;
/** Google and GitHub as far as the server sees them. A code is the person's id. */
const providers = (async (url: string, init?: RequestInit) => {
  if (url.includes('/user')) return Response.json({ id: people[new Headers(init!.headers).get('authorization')!.slice(7)] });
  const code = String((init!.body as URLSearchParams).get('code'));
  if (code === 'bad') return Response.json({ error: 'bad_verification_code' });
  return Response.json(url.includes('google') ? { id_token: `x.${Buffer.from(JSON.stringify({ sub: code })).toString('base64url')}.x` } : { access_token: code });
}) as unknown as typeof fetch;

/** A browser: keeps cookies and sends the page's origin. */
class Visitor {
  jar = new Map<string, string>();
  /** Whom the page shows. Follows the session unless a test holds on to it. */
  shows: string | null = null;
  async send(method: string, path: string, data?: unknown, headers: Record<string, string> = {}) {
    const r = await app(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, cookie: [...this.jar].map(c => c.join('=')).join('; '), 'x-player': this.shows ?? this.id(), ...headers }, body: data === undefined ? undefined : JSON.stringify(data) }));
    for (const c of r.headers.getSetCookie()) { const [, k, v] = c.match(/^([^=]+)=([^;]*)/)!; if (v) this.jar.set(k, v); else this.jar.delete(k); }
    return r;
  }
  id() { const t = this.jar.get('__Host-sid'); return (t && new Players(db).who(t)?.id) || ''; }
  async json(method: string, path: string, data?: unknown) { const r = await this.send(method, path, data); return { status: r.status, body: await r.json() as any }; }
  async signIn(provider: string, code: string) {
    const to = new URL((await this.send('GET', `/auth/${provider}`)).headers.get('location')!);
    return (await this.send('GET', `/auth/${provider}/callback?code=${code}&state=${to.searchParams.get('state')}`)).headers.get('location');
  }
}
const guest = async (name = 'Ann') => { const v = new Visitor(); await v.json('POST', '/api/guest', { name }); return v; };
/** Lets the next fight start without waiting out the gap. */
const rest = () => db.run('UPDATE fights SET at = at - 60000');
/** A ranked fight for a garage robot, after a pause. */
const fight = async (v: Visitor, source = 'r1', robot: unknown = file()) => { rest(); return v.json('POST', `/api/robots/${source}/fight`, { robot }); };
const mine = async (v: Visitor) => (await v.json('GET', '/api/robots')).body as any[];
const active = async (v: Visitor) => (await mine(v)).filter(r => r.active).map(r => r.name);

beforeEach(async () => {
  db = openDb(':memory:'); result = { winner: 0, reason: 'ring-out', time: 5 }; people = { gh1: 101 };
  ranked = new Ranked(db, { weigh: async () => 3, fight: async () => result }, 'game-1');
  await ranked.open(house);
  app = createApp({ db, ranked, origin: ORIGIN, keys: { google: { id: 'g', secret: 's' }, github: { id: 'h', secret: 's' } }, dist: '/nonexistent', fetch: providers });
});

describe('players', () => {
  test('a guest needs only a name, and the cookie is locked down', async () => {
    const v = new Visitor(), r = await v.send('POST', '/api/guest', { name: '  Ann\n Bee ' });
    expect(r.headers.get('set-cookie')).toMatch(/^__Host-sid=.+HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
    expect((await v.json('GET', '/api/me')).body.player).toMatchObject({ name: 'Ann Bee', linked: [] });
    expect(JSON.stringify(db.query('SELECT * FROM sessions').all())).not.toContain(v.jar.get('__Host-sid')!);
  });
  test('writes from another site are refused', async () => {
    const v = await guest();
    expect((await v.send('POST', '/api/logout', {}, { origin: 'https://evil.sumo.test' })).status).toBe(403);
  });
  test('sign-in keeps a guest\'s robots and brings them to another device', async () => {
    const a = await guest();
    await fight(a);
    expect(await a.signIn('google', 'p1')).toBe('/#/account/done');
    expect((await a.json('GET', '/api/me')).body.player).toMatchObject({ name: 'Ann', linked: ['google'] });
    const b = await guest('Phone');
    await fight(b, 'r2', file('Second'));
    await b.signIn('google', 'p1');
    expect((await b.json('GET', '/api/me')).body.player.name).toBe('Ann');
    expect(await active(b)).toEqual(['Bot', 'Second']);
  });
  test('a new account has no name until its owner chooses one', async () => {
    const v = new Visitor();
    expect(await v.signIn('google', 'p1')).toBe('/#/account/new');
    expect((await v.json('GET', '/api/me')).body.player.name).toBe('');
    expect((await fight(v)).status).toBe(409);
    expect((await v.json('PATCH', '/api/me', { name: 'Kei' })).body.player).toMatchObject({ name: 'Kei', linked: ['google'] });
    expect((await fight(v)).status).toBe(201);
    expect(await v.signIn('google', 'p1')).toBe('/#/account/done');
  });
  test('a second provider is another account, and never swallows a claimed one', async () => {
    const v = await guest('Bob');
    await fight(v);
    await v.signIn('google', 'p1');
    expect(await v.signIn('github', 'gh1')).toBe('/#/account/new');
    expect((await v.json('GET', '/api/me')).body.player).toMatchObject({ name: '', linked: ['github'] });
    expect(await mine(v)).toEqual([]);
    await v.signIn('google', 'p1');
    expect((await v.json('GET', '/api/me')).body.player.name).toBe('Bob');
    expect(await active(v)).toEqual(['Bot']);
  });
  test('a merge keeps to the robot limit and keeps the rest as inactive', async () => {
    const a = await guest();
    await a.signIn('google', 'p1');
    for (let i = 0; i < LIMITS.robots - 1; i++) await fight(a, `a${i}`, file(`A${i}`));
    const b = await guest('Phone');
    result = { winner: 1, reason: 'ring-out', time: 5 }; await fight(b, 'b0', file('Weak'));
    result = { winner: 0, reason: 'ring-out', time: 5 }; await fight(b, 'b1', file('Strong')); await fight(b, 'a0', file('Again'));
    await b.signIn('google', 'p1');
    expect(await active(b)).toEqual(['A0', 'A1', 'A2', 'A3', 'Strong']);
    expect((await mine(b)).filter(r => !r.active).map(r => r.name).sort()).toEqual(['Again', 'Weak']);
    // The same garage robot goes on with the entry that is on the leaderboard.
    expect((await fight(b, 'a0', file('A0'))).status).toBe(201);
    expect((await fight(b, 'b0', file('Weak'))).status).toBe(409);
    expect(await active(b)).toHaveLength(LIMITS.robots);
  });
  test('one garage robot has one entry after a merge, whichever of the two is retired', async () => {
    const a = await guest();
    await fight(a); await a.signIn('google', 'p1');
    const [first] = await mine(a), b = await guest('Phone');
    await fight(b); await fight(b);
    await b.signIn('google', 'p1');
    await b.json('DELETE', `/api/robots/${first.id}`);
    expect((await fight(b)).body.match.sides[0].id).toBe(first.id);
    expect((await mine(b)).filter(r => r.source === 'r1')).toHaveLength(1);
  });
  test('a page that shows someone else can neither rename, delete nor fight', async () => {
    const v = await guest('Ann');
    await v.signIn('google', 'p1');
    v.shows = v.id();
    await v.signIn('google', 'p2');
    expect((await v.json('PATCH', '/api/me', { name: 'Oops' })).status).toBe(412);
    expect((await v.json('DELETE', '/api/me')).status).toBe(412);
    expect((await fight(v)).status).toBe(412);
    expect((await v.send('DELETE', '/api/me', undefined, { 'x-player': '' })).status).toBe(412);
    // Nor may a page that shows nobody start a guest.
    expect((await v.json('POST', '/api/guest', { name: 'New' })).status).toBe(412);
    expect(db.query('SELECT count(*) AS n FROM players').get()).toEqual({ n: 2 });
  });
  test('a forged or failed sign-in changes nothing', async () => {
    const v = await guest();
    await v.send('GET', '/auth/google');
    expect((await v.send('GET', '/auth/google/callback?code=p9&state=wrong')).headers.get('location')).toBe('/#/account/failed');
    expect(await v.signIn('github', 'bad')).toBe('/#/account/failed');
    expect(await v.signIn('github', 'nobody')).toBe('/#/account/failed');
    expect(db.query('SELECT count(*) AS n FROM identities').get()).toEqual({ n: 0 });
  });
  test('deleting an account removes its robots but not the results, which then offer no replay', async () => {
    const v = await guest(), { id } = (await fight(v)).body.match;
    expect((await v.json('GET', '/api/fights')).body).toMatchObject([{ id, replayable: true }]);
    await v.json('DELETE', '/api/me');
    expect((await v.json('GET', '/api/me')).body.player).toBeNull();
    expect(db.query('SELECT count(*) AS n FROM robots WHERE player_id IS NOT NULL').get()).toEqual({ n: 0 });
    expect((await v.json('GET', '/api/fights')).body).toMatchObject([{ id, replayable: false }]);
    expect((await v.json('GET', `/api/fights/${id}`)).body).toMatchObject({ data: null, match: { replayable: false } });
  });
});

describe('robots', () => {
  test('refuses what could not fight', async () => {
    const v = await guest(), put = (robot: unknown) => fight(v, 'r1', robot);
    expect((await put({ ...file(), brain: null })).status).toBe(400);
    expect((await put({ ...file(), brain: { ...file().brain, theta: [1] } })).status).toBe(400);
    expect((await put('nonsense')).status).toBe(400);
    expect((await put({ ...file(), design: { root: { type: 'core', size: 'l', slots: Object.fromEntries(['fl', 'fr', 'bl', 'br', 'front', 'back', 'left', 'right', 'top'].map(s => [s, { type: 'spinner', size: 'l' }])) } }, brain: null })).status).toBe(400);
    expect((await fight(new Visitor())).status).toBe(401);
    expect(await mine(v)).toEqual([]);
  });
  test('each fight brings the latest build, keeps the rating and the old version', async () => {
    const v = await guest();
    await fight(v); await fight(v);
    const versions = () => (db.query('SELECT count(*) AS n FROM versions v JOIN robots r ON r.id = v.robot_id WHERE r.source = ?').get('r1') as { n: number }).n;
    expect(versions()).toBe(1);
    const brain = file().brain;
    await fight(v, 'r1', { ...file('Better'), brain: { ...brain, theta: brain.theta.map((x: number) => x + .01) } });
    expect(versions()).toBe(2);
    expect(await mine(v)).toMatchObject([{ name: 'Better', source: 'r1', matches: 3, wins: 3 }]);
  });
  test('a robot id from someone else\'s garage is just another robot', async () => {
    const v = await guest(), other = await guest('Eve');
    await fight(v); await fight(other, 'r1', file('Eves'));
    const [a] = await mine(v), [b] = await mine(other);
    expect(a.id).not.toBe(b.id);
    expect((await other.json('DELETE', `/api/robots/${a.id}`)).status).toBe(404);
    expect((await other.json('GET', '/api/board')).body.find((r: any) => r.id === a.id)).toMatchObject({ owner: 'other', source: null, player: 'Ann' });
  });
  test('the number on the leaderboard is capped; one taken off keeps its rating and can return', async () => {
    const v = await guest();
    for (let i = 0; i < LIMITS.robots; i++) expect((await fight(v, `r${i}`)).status).toBe(201);
    expect((await fight(v, 'extra')).status).toBe(409);
    const [first] = await mine(v);
    await v.json('DELETE', `/api/robots/${first.id}`);
    expect((await v.json('GET', `/api/robots/${first.id}`)).status).toBe(404);
    expect((await fight(v, 'extra')).status).toBe(201);
    expect((await fight(v, 'r0')).status).toBe(409);
    await v.json('DELETE', `/api/robots/${(await mine(v))[0].id}`);
    expect((await fight(v, 'r0')).body.match.sides[0]).toMatchObject({ id: first.id, eloBefore: first.elo });
  });
  test('a ranked robot can be fetched for a friendly fight', async () => {
    expect((await new Visitor().json('GET', `/api/robots/${one.id}`)).body.design).toEqual(one.design);
  });
});

describe('ranked fights', () => {
  test('move both ratings together and never meet your own robot', async () => {
    const v = await guest();
    await fight(v, 'r2', file('Twin'));
    for (let i = 0; i < 12; i++) {
      const f = (await fight(v)).body, [a, b] = f.match.sides;
      expect(b.name).not.toBe('Twin');
      expect(a.eloAfter).toBeGreaterThan(a.eloBefore); expect(b.eloAfter).toBeLessThan(b.eloBefore);
      expect(f.data.fighters).toHaveLength(2);
    }
    expect((await v.json('GET', '/api/board')).body.find((r: any) => r.source === 'r1')).toMatchObject({ owner: 'me', wins: 12, matches: 12, form: Array(8).fill('win') });
  });
  test('a glitch changes no rating', async () => {
    result = { winner: null, reason: 'glitch', time: 1 };
    const v = await guest();
    await fight(v);
    expect((await mine(v))[0]).toMatchObject({ elo: 1000, matches: 0 });
  });
  test('fights are paced and capped per day', async () => {
    const v = await guest(), go = () => v.json('POST', '/api/robots/r1/fight', { robot: file() });
    expect((await Promise.all([go(), go()])).map(r => r.status).sort()).toEqual([201, 429]);
    expect((await go()).status).toBe(429);
    rest(); expect((await go()).status).toBe(201);
    const [f] = db.query('SELECT * FROM fights').all() as any[];
    for (let i = 0; i < LIMITS.fightsPerDay; i++) db.query('INSERT INTO fights SELECT ?, at - 60000, game, seed, player_id, a_robot, a_version, a_name, a_before, a_after, b_robot, b_version, b_name, b_before, b_after, winner, reason, time FROM fights WHERE id = ?').run(`x${i}`, f.id);
    expect((await go()).body.error).toMatch(/in a day/);
  });
  test('after a physics change robots are checked again and old replays are retired', async () => {
    const v = await guest(), { match: { id: fought, sides: [{ id }] } } = (await fight(v)).body;
    let kg = 3;
    const next = new Ranked(db, { weigh: async () => kg, fight: async () => result }, 'game-2');
    await next.open(house);
    expect(next.replay(fought)).toMatchObject({ data: null, match: { replayable: false } });
    expect(next.board(null).some(r => (r as any).id === id)).toBe(true);
    kg = 9;
    await new Ranked(db, { weigh: async () => kg, fight: async () => result }, 'game-3').open(house);
    expect(next.board(null).some(r => (r as any).id === id)).toBe(false);
    // It gives up its place, so others can take it.
    expect(await mine(v)).toMatchObject([{ active: false }]);
    db.run('UPDATE robots SET ready = 1 WHERE player_id IS NULL');
    for (let i = 0; i < LIMITS.robots; i++) expect((await fight(v, `new${i}`)).status).toBe(201);
  });
  test('a fight that fails publishes nothing', async () => {
    const v = await guest(), brain = file().brain, broken = async () => { throw new Busy('busy'); };
    ranked['physics'] = { weigh: async () => 3, fight: broken };
    expect((await fight(v)).status).toBe(503);
    expect(await mine(v)).toEqual([]);
    ranked['physics'] = { weigh: async () => 3, fight: async () => result };
    await fight(v);
    const stored = () => db.query("SELECT r.*, v.brain FROM robots r JOIN versions v ON v.id = r.version_id WHERE r.source = 'r1'").get(), before = stored();
    ranked['physics'] = { weigh: async () => 3, fight: broken };
    expect((await fight(v, 'r1', { ...file('New'), brain: { ...brain, theta: brain.theta.map((x: number) => x + .01) } })).status).toBe(503);
    expect(stored()).toEqual(before);
  });
  test('a robot taken off during its fight stays off, and the fight still counts', async () => {
    const v = await guest(), retrained = { ...file('New'), brain: { ...file().brain, theta: file().brain.theta.map((x: number) => x + .01) } };
    await fight(v);
    const [{ id }] = await mine(v), off = () => v.json('DELETE', `/api/robots/${id}`);
    ranked['physics'] = { weigh: async () => 3, fight: async () => { await off(); return result; } };
    for (const [i, robot] of [file(), retrained].entries()) {
      expect((await fight(v, 'r1', robot)).status).toBe(201);
      expect(await mine(v)).toMatchObject([{ id, active: false, matches: 2 + i }]);
    }
    // Only a fight asked for afterwards brings it back.
    ranked['physics'] = { weigh: async () => 3, fight: async () => result };
    await fight(v);
    expect(await mine(v)).toMatchObject([{ id, active: true, matches: 4 }]);
  });
  test('a busy server says so, and an account deleted during the check is not an error', async () => {
    const v = await guest(), weigh = (fn: () => Promise<number>) => { ranked['physics'] = { weigh: fn, fight: async () => result }; };
    weigh(async () => { throw new Busy('busy'); });
    expect((await fight(v)).status).toBe(503);
    weigh(async () => { await v.json('DELETE', '/api/me'); return 3; });
    expect((await fight(v)).status).toBe(401);
  });
});

describe('with real physics', () => {
  let f: any;
  beforeAll(() => { f = null; });
  test('a stored fight replays to the same end from its seed', async () => {
    ranked = new Ranked(db, real, gameVersion());
    await ranked.open(house);
    const p = db.query("INSERT INTO players VALUES ('p', 'P', 0) RETURNING id").get() as { id: string };
    f = await ranked.fight(p.id, 'r1', JSON.stringify(file()));
    const m = new Match(await loadPhysics(), f.data.fighters[0], f.data.fighters[1], f.match.seed, f.data.rules), o = m.run();
    m.dispose();
    expect(o).toEqual({ winner: f.match.winner, reason: f.match.reason, time: f.match.time });
  });
  test('a hung job is stopped and the next one still runs', async () => {
    const p = new Physics(50, 1);
    await expect(p.weigh(one.design)).rejects.toThrow('too long');
    p['timeout'] = 15_000;
    expect(await p.weigh(one.design)).toBeGreaterThan(1);
    p.stop();
  });
});

test('files outside the built page are not served', async () => {
  for (const p of ['/../package.json', '/%2e%2e/package.json', '/..%2fpackage.json', '/', '/assets/']) expect((await app(new Request(ORIGIN + p))).status).toBe(404);
});
