import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Outcome } from '../../src/core/arena.ts';
import { HOUSE } from '../../src/core/house.ts';
import { Match } from '../../src/core/match.ts';
import { loadPhysics } from '../../src/core/physics.ts';
import { COMMANDS } from '../../kit/commands.ts';
import { newBrain } from '../../src/core/policy.ts';
import { robotXml } from '../../src/core/mjcf.ts';
import { createApp } from '../../server/app.ts';
import { Garage } from '../../server/garage.ts';
import { openDb } from '../../server/db.ts';
import { gameVersion } from '../../server/game-version.ts';
import { Busy, Physics } from '../../server/physics.ts';
import { League } from '../../server/league.ts';
import { LIMITS, RATING } from '../../server/limits.ts';
import { Players } from '../../server/players.ts';
import { TOOLS } from '../../server/agent.ts';
import { meetings, Ranked } from '../../server/ranked.ts';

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
  app = createApp({ db, ranked, physics: { weigh: async () => 3, fight: async () => ({ ...result, breaks: [{ side: 1 as const, path: 'front' }] }) }, origin: ORIGIN, keys: { google: { id: 'g', secret: 's' }, github: { id: 'h', secret: 's' } }, dist: '/nonexistent', fetch: providers });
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
  test('each fight brings the latest build and keeps the old version; a new one starts near the rating with a new record', async () => {
    const v = await guest();
    await fight(v); await fight(v);
    const [old] = await mine(v), versions = () => (db.query('SELECT count(*) AS n FROM versions v JOIN robots r ON r.id = v.robot_id WHERE r.source = ?').get('r1') as { n: number }).n;
    expect(versions()).toBe(1);
    const brain = file().brain;
    const f = await fight(v, 'r1', { ...file('Better'), brain: { ...brain, theta: brain.theta.map((x: number) => x + .01) } });
    expect(versions()).toBe(2);
    expect(Math.abs(f.body.match.sides[0].eloBefore - old.elo)).toBeLessThan(1);
    expect(await mine(v)).toMatchObject([{ name: 'Better', source: 'r1', matches: 1, wins: 1 }]);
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
    expect((await fight(v, 'r0')).body.match.sides[0]).toMatchObject({ id: first.id, eloBefore: expect.closeTo(first.elo, -2) });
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
    for (let i = 0; i < LIMITS.fightsPerDay; i++) db.query('INSERT INTO fights (id, at, game, seed, player_id, a_robot, a_version, a_name, a_before, a_after, b_robot, b_version, b_name, b_before, b_after, winner, reason, time) SELECT ?, at - 60000, game, seed, player_id, a_robot, a_version, a_name, a_before, a_after, b_robot, b_version, b_name, b_before, b_after, winner, reason, time FROM fights WHERE id = ?').run(`x${i}`, f.id);
    expect((await go()).body.error).toMatch(/in a day/);
  });
  test('after a physics change robots are checked again and old replays are retired', async () => {
    const v = await guest(), { match: { id: fought, sides: [{ id }] } } = (await fight(v)).body;
    let kg = 3;
    const next = new Ranked(db, { weigh: async () => kg, fight: async () => result }, 'game-2');
    await next.open(house);
    expect(next.replay(fought)).toMatchObject({ data: null, match: { replayable: false } });
    expect(next.board(null).find(r => (r as any).id === id)).toMatchObject({ matches: 0, form: [] });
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
      expect(await mine(v)).toMatchObject([{ id, active: false, matches: 2 - i }]);
    }
    // Only a fight asked for afterwards brings it back.
    ranked['physics'] = { weigh: async () => 3, fight: async () => result };
    await fight(v);
    expect(await mine(v)).toMatchObject([{ id, active: true, matches: 1 }]);
  });
  test('a busy server says so, and an account deleted during the check is not an error', async () => {
    const v = await guest(), weigh = (fn: () => Promise<number>) => { ranked['physics'] = { weigh: fn, fight: async () => result }; };
    weigh(async () => { throw new Busy('busy'); });
    expect((await fight(v)).status).toBe(503);
    weigh(async () => { await v.json('DELETE', '/api/me'); return 3; });
    expect((await fight(v)).status).toBe(401);
  });
});

describe('agents', () => {
  const call = async (method: string, path: string, key?: string, data?: unknown) => {
    const r = await app(new Request(ORIGIN + path, { method, headers: key ? { authorization: `Bearer ${key}` } : {}, body: data === undefined ? undefined : JSON.stringify(data) }));
    return { status: r.status, body: await r.json() as any };
  };
  test('register themselves and fight without a browser', async () => {
    const { body: { key, player } } = await call('POST', '/api/agents', undefined, { name: 'Robo Ann' });
    expect(player.name).toBe('Robo Ann');
    expect(JSON.stringify(db.query('SELECT * FROM sessions').all())).not.toContain(key);
    const { status, body } = await call('POST', '/api/robots/bot/fight', key, { robot: file() });
    expect(status).toBe(201);
    expect(body.match.sides[0].name).toBe('Bot');
    expect((await call('GET', '/api/robots', key)).body).toMatchObject([{ name: 'Bot', source: 'bot', active: true }]);
    expect((await call('GET', `/api/fights?robot=${body.match.sides[0].id}`)).body).toHaveLength(1);
    expect((await call('GET', '/api/fights?robot=nobody')).body).toEqual([]);
    expect((await call('POST', '/api/robots/bot/fight', 'wrong', { robot: file() })).status).toBe(401);
    expect((await call('POST', '/api/robots/bot/fight', undefined, { robot: file() })).status).toBe(403);
  });
  test('a player\'s agent key manages robots but not the account, and a new one replaces it', async () => {
    const v = await guest(), { key } = (await v.json('POST', '/api/key')).body;
    expect((await call('GET', '/api/me', key)).body.player.name).toBe('Ann');
    await call('POST', '/api/robots/bot/fight', key, { robot: file() });
    expect((await v.json('GET', '/api/robots')).body).toHaveLength(1);
    for (const [m, p] of [['DELETE', '/api/me'], ['PATCH', '/api/me'], ['POST', '/api/key'], ['POST', '/api/logout']]) expect((await call(m, p, key, { name: 'x' })).status).toBe(403);
    // Neither secret works in the other's place.
    expect((await call('GET', '/api/me', v.jar.get('__Host-sid')!)).status).toBe(401);
    const thief = new Visitor(); thief.jar.set('__Host-sid', key);
    expect((await thief.json('GET', '/api/me')).body.player).toBeNull();
    const next = (await v.json('POST', '/api/key')).body.key;
    expect((await call('GET', '/api/me', key)).status).toBe(401);
    // Signing in to an account the player had before keeps the agent connected.
    const old = await guest('Old'); await old.signIn('google', 'p1'); await v.signIn('google', 'p1');
    expect((await call('GET', '/api/me', next)).body.player.name).toBe('Old');
    expect((await call('GET', '/api/robots', next)).body).toHaveLength(1);
  });
  test('when two accounts with an agent merge, only the newer key goes on', async () => {
    const connect = async (v: Visitor) => (await v.json('POST', '/api/key')).body.key as string;
    for (const newer of ['guest', 'account']) {
      const account = await guest('Old'), v = await guest('Phone');
      await account.signIn('google', newer);
      const keys: Record<string, string> = {};
      for (const who of newer === 'guest' ? ['account', 'guest'] : ['guest', 'account']) keys[who] = await connect(who === 'guest' ? v : account);
      await v.signIn('google', newer);
      expect((await call('GET', '/api/me', keys[newer])).body.player.name).toBe('Old');
      expect((await call('GET', '/api/me', keys[newer === 'guest' ? 'account' : 'guest'])).status).toBe(401);
    }
  });
  test('a page that shows someone else gets no key', async () => {
    const v = await guest(); v.shows = 'somebody';
    expect((await v.json('POST', '/api/key')).status).toBe(412);
  });
  test('a player allows the kit in the browser, which gets a key once and only with its verifier', async () => {
    const v = await guest(), verifier = 'v'.repeat(43), challenge = createHash('sha256').update(verifier).digest('base64url');
    const allow = async () => (await v.json('POST', '/api/connect', { challenge })).body.code as string;
    const redeem = (code: unknown, proof: unknown = verifier) => call('POST', '/api/token', undefined, { code, verifier: proof });
    const old = (await v.json('POST', '/api/key')).body.key, code = await allow();
    // Allowing changes nothing until the kit comes for the key.
    expect((await call('GET', '/api/me', old)).status).toBe(200);
    const r = await redeem(code);
    expect(r).toMatchObject({ status: 201, body: { player: { name: 'Ann' } } });
    expect((await call('GET', '/api/me', r.body.key)).body.player.name).toBe('Ann');
    expect((await call('GET', '/api/me', old)).status).toBe(401);
    expect((await redeem(code)).status).toBe(400);
    // A wrong verifier uses the code up.
    const second = await allow();
    expect((await redeem(second, 'x'.repeat(43))).status).toBe(400); expect((await redeem(second)).status).toBe(400);
    const replaced = await allow(); await allow(); expect((await redeem(replaced)).status).toBe(400);
    expect((await redeem(undefined)).status).toBe(400);
    // A key made by hand after the approval is the newer wish.
    const before = await allow(), manual = (await v.json('POST', '/api/key')).body.key;
    expect((await redeem(before)).status).toBe(400);
    expect((await call('GET', '/api/me', manual)).status).toBe(200);
    const late = await allow(), now = Date.now;
    try { Date.now = () => now() + 61_000; expect((await redeem(late)).status).toBe(400); } finally { Date.now = now; }
    // Only the player's own page can allow it.
    expect((await v.json('POST', '/api/connect', { challenge: 'short' })).status).toBe(400);
    expect((await v.send('POST', '/api/connect', { challenge }, { origin: 'https://evil.test' })).status).toBe(403);
    expect((await call('POST', '/api/connect', manual, { challenge })).status).toBe(403);
    expect((await new Visitor().json('POST', '/api/connect', { challenge })).status).toBe(401);
    const gone = await allow(); await v.send('DELETE', '/api/me');
    expect((await redeem(gone)).status).toBe(400);
  });
  test('the kit\'s link leads to the page, and nowhere else', async () => {
    const to = async (path: string) => { const r = await app(new Request(`http://localhost:8790${path}`)); return r.headers.get('location') ?? r.status; };
    expect(await to('/connect/5000/ab-c/d_e')).toBe(`${ORIGIN}/#/connect/5000/ab-c/d_e`);
    for (const p of ['/connect', '/connect//evil.test', '/connect/a/b/c/d', '/connect/a%0d%0ab']) expect(await to(p)).toBe(404);
  });
  test('brains may have another shape, within limits', async () => {
    const { body: { key } } = await call('POST', '/api/agents', undefined, { name: 'Robo' }), ms = robotXml(one.design, 'a').motors;
    const put = (net: object, brain = newBrain(ms, 1, true, { hidden: [32, 32], activation: 'relu', memory: 4 })) => { rest(); return call('POST', '/api/robots/bot/fight', key, { robot: { ...file(), brain: { ...brain, version: 1, net: { ...brain.net, ...net } } } }); };
    const blank = await call('POST', '/api/robots/bot/fight', key, { robot: { ...file(), brain: newBrain(ms, 1, true, { hidden: [32, 32], activation: 'tanh', memory: 0 }) } });
    expect(blank).toMatchObject({ status: 400, body: { error: expect.stringMatching(/^Train this/) } });
    const { status, body } = await put({});
    expect(status).toBe(201);
    expect(body.data.fighters[0].brain.net).toEqual({ hidden: [32, 32], activation: 'relu', memory: 4 });
    const { body: board } = await call('GET', '/api/board');
    expect(board.find((r: any) => r.name === 'Bot').net).toEqual({ hidden: [32, 32], activation: 'relu', memory: 4 });
    expect(board.find((r: any) => r.id === one.id).net).toBeNull();
    for (const [net, why] of [[{ hidden: [32] }, /wrong length/], [{ hidden: [1e9] }, /hidden/], [{ hidden: 'x' }, /hidden/], [{ hidden: [128, 128] }, /limit/], [{ activation: 'sin' }, /activation/], [{ memory: -1 }, /memory/]] as const) {
      const r = await put(net);
      expect(r.status).toBe(400); expect(r.body.error).toMatch(why);
    }
  });
  test('the guide is complete and every download in it exists', async () => {
    const r = await app(new Request(`${ORIGIN}/agents.md`)), text = await r.text();
    expect(r.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    expect(text).not.toMatch(/\{\{|undefined|NaN/);
    for (const t of TOOLS) expect(text).toContain(`- \`${t.name}\`: `);
    for (const c of COMMANDS) expect(text).toContain(`### ${c.name}\n`);
    const links = new Set(text.match(/https:\/\/sumo\.test\/kit\/[\w.-]+/g));
    expect(links.size).toBe(4);
    for (const l of links) expect((await app(new Request(l))).status).toBe(200);
    for (const p of ['/kit/nope.py', '/kit/..%2fmain.ts', '/kit/main.ts']) expect((await app(new Request(ORIGIN + p))).status).toBe(404);
  });
  test('the packed kit builds, trains and fights', async () => {
    const dir = resolve('node_modules/.kit-test');
    rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
    // Inside node_modules, so that it finds the physics engine as an installed package would.
    await new Bun.Archive(await (await app(new Request(`${ORIGIN}/kit/servo-sumo.tgz`))).bytes()).extract(dir);
    const server = Bun.serve({ port: 0, fetch: r => app(r) });
    const sumo = async (...args: string[]) => {
      const p = Bun.spawn([process.execPath, `${dir}/package/sumo.mjs`, ...args], { env: { ...process.env, SERVO_SUMO_DIR: `${dir}/home`, SERVO_SUMO_URL: server.url.href, SERVO_SUMO_KEY: '' }, stdout: 'pipe', stderr: 'pipe', stdin: 'pipe' });
      p.stdin.end();
      const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
      return { out: out.startsWith('{') || out.startsWith('[') ? JSON.parse(out) : out, err, code: await p.exited };
    };
    try {
      expect((await sumo('build', 'Kit Bot', '--like', one.id)).out).toMatchObject({ name: 'Kit Bot', problems: [] });
      expect((await sumo('train', 'Kit Bot', '--lesson', 'move', '--rounds', '1', '--pairs', '2', '--workers', '2')).out).toMatchObject({ state: 'finished', round: 1 });
      expect((await sumo('practice', 'Kit Bot', '--against', one.id, '--fights', '2')).out.opponents).toHaveLength(1);
      expect((await sumo('fight', 'Kit Bot')).err).toMatch(/register/);
      expect((await sumo('train', 'Kit Bot', '--lr', 'oops')).err).toMatch(/number/);
      expect((await sumo('register', 'Kitty')).out.player).toBe('Kitty');
      expect((await sumo('fight', 'Kit Bot')).out[0]).toMatchObject({ result: 'win' });
      rest(); expect((await sumo('fight', 'Kit Bot')).out[0]).toMatchObject({ result: 'win' });
      expect((await sumo('rename', 'Kit Bot', 'Kit Two')).code).toBe(0);
      rest(); await sumo('fight', 'Kit Two');
      const { garage: [own], ranked: [entry] } = (await sumo('robots')).out;
      expect(entry).toMatchObject({ id: own.ranked_id, source: own.id, name: 'Kit Two', player: 'Kitty', won: 3 });
      expect((await sumo('fights', 'Kit Two')).out).toHaveLength(3);
      expect((await sumo('retire', 'Kit Two')).err).toMatch(/id/);
      for (let i = 0; i < 2; i++) expect((await sumo('retire', own.ranked_id)).out).toEqual({ retired: own.ranked_id });
      expect(await (await app(new Request(`${ORIGIN}/api/robots/${own.ranked_id}`))).status).toBe(404);
      expect((await sumo('build')).code).toBe(1);
      // Training that an agent asked for at /mcp, done by this command. The agent's key works there too.
      const { key } = Object.values(JSON.parse(readFileSync(`${dir}/home/account.json`, 'utf8')))[0] as { key: string };
      const tool = async (name: string, args: object) => JSON.parse((await call('POST', '/mcp', key, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).body.result.content[0].text);
      await tool('build', { name: 'Far Bot', like: one.id });
      const had = (await tool('robot', { name: 'Far Bot' })).rounds_trained, { or_run } = await tool('train', { name: 'Far Bot', rounds: 2, pairs: 2, episodes: 1, against: [one.id] });
      expect((await app(new Request(or_run.split(' ')[2]))).status).toBe(200);
      expect((await sumo('work', or_run.split(' ').at(-1))).out).toEqual({ robot: 'Far Bot', state: 'finished' });
      expect(await tool('training', {})).toMatchObject({ state: 'finished', round: 2, saved_rounds: 2 });
      expect((await tool('robot', { name: 'Far Bot' })).rounds_trained).toBe(had + 2);
      expect((await sumo('work', 'wrong')).err).toMatch(/expired/);
      expect((await sumo('mcp')).err).toMatch(/\/mcp/);
    } finally { server.stop(true); rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);
});

describe('agents at /mcp', () => {
  const BACK = 'https://claude.ai/api/mcp/auth_callback', verifier = 'v'.repeat(50), challenge = createHash('sha256').update(verifier).digest('base64url');
  const post = async (path: string, body: string | URLSearchParams, headers: Record<string, string> = {}) => { const r = await app(new Request(ORIGIN + path, { method: 'POST', body, headers })); return { status: r.status, headers: r.headers, body: await r.json().catch(() => null) as any }; };
  const register = async (redirect_uris: unknown = [BACK], client_name = 'Claude') => post('/oauth/register', JSON.stringify({ redirect_uris, client_name }));
  const query = (client_id: string, more: Record<string, string> = {}) => new URLSearchParams({ response_type: 'code', client_id, redirect_uri: BACK, code_challenge: challenge, code_challenge_method: 'S256', state: 's&1', resource: `${ORIGIN}/mcp`, ...more }).toString();
  const token = (form: Record<string, string>) => post('/oauth/token', new URLSearchParams(form));
  const approve = async (v: Visitor, q: string) => new URL((await v.json('POST', '/api/authorize', { query: q, allow: true })).body.to).searchParams;
  async function connect(v: Visitor) {
    const client_id = (await register()).body.client_id as string, code = (await approve(v, query(client_id))).get('code')!;
    return { client_id, code, ...(await token({ grant_type: 'authorization_code', client_id, code, redirect_uri: BACK, code_verifier: verifier, resource: `${ORIGIN}/mcp` })).body as { access_token: string; refresh_token: string } };
  }
  const rpc = (key: string | undefined, method: string, params: object = {}, headers: Record<string, string> = {}) => post('/mcp', JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), { ...(key && { authorization: `Bearer ${key}` }), ...headers });
  const tool = async (key: string, name: string, args: object = {}) => { const { result: r } = (await rpc(key, 'tools/call', { name, arguments: args })).body, text = r.content[0].text; return r.isError ? { error: text } : JSON.parse(text); };
  const work = (code: string, path: string, body: object) => post(`/api/work${path}`, JSON.stringify({ runner: 'pc', finishes: true, ...body }), { authorization: `Bearer ${code}` });

  test('an app finds its way from the address alone, and the player lets it in', async () => {
    const no = await rpc(undefined, 'initialize'), meta = no.headers.get('www-authenticate')!.match(/resource_metadata="([^"]+)"/)![1];
    expect(no.status).toBe(401);
    const about = await (await app(new Request(meta))).json() as any;
    expect(about.resource).toBe(`${ORIGIN}/mcp`);
    const site = await (await app(new Request(`${about.authorization_servers[0]}/.well-known/oauth-authorization-server`))).json() as any;
    expect(site).toMatchObject({ issuer: ORIGIN, code_challenge_methods_supported: ['S256'], registration_endpoint: `${ORIGIN}/oauth/register` });
    const v = await guest(), { client_id } = (await register()).body, q = query(client_id), page = (await app(new Request(`${site.authorization_endpoint}?${q}`))).headers.get('location')!;
    expect(page.startsWith(`${ORIGIN}/#/connect/app/`)).toBe(true);
    expect(decodeURIComponent(page.split('/').at(-1)!)).toBe(q);
    expect((await v.json('GET', `/api/authorize?${q}`)).body).toEqual({ name: 'Claude', host: 'claude.ai', local: false });
    const back = await approve(v, q);
    expect(back.get('state')).toBe('s&1'); expect(back.get('iss')).toBe(ORIGIN);
    const form = { grant_type: 'authorization_code', client_id, code: back.get('code')!, redirect_uri: BACK, code_verifier: verifier }, t = await token(form);
    expect(t).toMatchObject({ status: 200, body: { token_type: 'Bearer', expires_in: 3600 } });
    expect(JSON.stringify(db.query('SELECT * FROM apps').all())).not.toContain(t.body.access_token);
    expect((await token(form)).body.error).toBe('invalid_grant');
    expect((await tool(t.body.access_token, 'robots')).player).toBe('Ann');
    // It is no key for the rest of the site.
    expect((await v.send('GET', '/api/me', undefined, { authorization: `Bearer ${t.body.access_token}` })).status).toBe(401);
    const [entry] = (await v.json('GET', '/api/apps')).body;
    expect(entry).toMatchObject({ name: 'Claude', host: 'claude.ai' });
    const stranger = await guest('Eve');
    expect((await stranger.json('DELETE', `/api/apps/${entry.id}`)).status).toBe(404);
    expect((await v.json('DELETE', `/api/apps/${entry.id}`)).status).toBe(200);
    expect((await rpc(t.body.access_token, 'ping')).status).toBe(401);
  });
  test('answers go nowhere the app did not register, and only the player gives them', async () => {
    for (const bad of [['http://evil.test/cb'], ['javascript:alert(1)'], [], 'x', ['https://a.test/#x'], ['cursor://x']]) expect((await register(bad)).body.error).toBe('invalid_redirect_uri');
    const v = await guest(), { client_id } = (await register(['http://localhost/callback', BACK])).body;
    const ask = async (more: Record<string, string>) => (await v.json('GET', `/api/authorize?${query(client_id, more)}`)).status;
    expect(await ask({ redirect_uri: 'http://localhost:5123/callback' })).toBe(200);
    for (const bad of [{ redirect_uri: 'https://evil.test/' }, { redirect_uri: 'http://localhost:5123/other' }, { redirect_uri: 'http://127.0.0.1:5/callback' }, { redirect_uri: `${BACK}/x` }, { code_challenge_method: 'plain' }, { resource: 'https://other.test/mcp' }, { client_id: 'x' }] as Record<string, string>[]) expect(await ask(bad)).toBe(400);
    const q = query(client_id);
    expect((await v.send('POST', '/api/authorize', { query: q, allow: true }, { origin: 'https://evil.test' })).status).toBe(403);
    expect((await new Visitor().json('POST', '/api/authorize', { query: q, allow: true })).status).toBe(401);
    v.shows = 'somebody'; expect((await v.json('POST', '/api/authorize', { query: q, allow: true })).status).toBe(412); v.shows = null;
    const no = new URL((await v.json('POST', '/api/authorize', { query: q, allow: false })).body.to).searchParams;
    expect(no.get('error')).toBe('access_denied'); expect(no.has('code')).toBe(false);
    // A wrong verifier uses the code up.
    const code = (await approve(v, q)).get('code')!, form = { grant_type: 'authorization_code', client_id, code, redirect_uri: BACK };
    expect((await token({ ...form, code_verifier: 'wrong' })).body.error).toBe('invalid_grant');
    expect((await token({ ...form, code_verifier: verifier })).body.error).toBe('invalid_grant');
  });
  test('tokens are renewed, and an old one that turns up later ends the connection', async () => {
    const v = await guest(), one = await connect(v), renew = (refresh_token: string) => token({ grant_type: 'refresh_token', client_id: one.client_id, refresh_token });
    const two = (await renew(one.refresh_token)).body;
    expect((await rpc(one.access_token, 'ping')).status).toBe(401);
    expect((await rpc(two.access_token, 'ping')).status).toBe(200);
    expect((await renew(one.refresh_token)).body.error).toBe('invalid_grant');
    expect((await rpc(two.access_token, 'ping')).status).toBe(200);
    db.run('UPDATE apps SET refreshed_at = refreshed_at - 120000');
    expect((await renew(one.refresh_token)).body.error).toBe('invalid_grant');
    expect((await rpc(two.access_token, 'ping')).status).toBe(401);
    const three = await connect(v), now = Date.now;
    try { Date.now = () => now() + 3_601_000; expect((await rpc(three.access_token, 'ping')).status).toBe(401); } finally { Date.now = now; }
  });
  test('speaks the new and the older protocol', async () => {
    const { access_token: key } = await connect(await guest()), V = 'io.modelcontextprotocol/protocolVersion', modern = { _meta: { [V]: '2026-07-28' } };
    const old = await rpc(key, 'initialize', { protocolVersion: '2025-06-18' });
    expect(old.body.result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'servo-sumo' } });
    expect((await rpc(key, 'tools/list')).body.result.tools.map((t: any) => t.name)).toEqual(TOOLS.map(t => t.name));
    const h = { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/list' };
    expect((await rpc(key, 'tools/list', modern, h)).body.result.resultType).toBe('complete');
    expect(await rpc(key, 'tools/list', modern, { ...h, 'mcp-method': 'ping' })).toMatchObject({ status: 400, body: { error: { code: -32020 } } });
    expect(await rpc(key, 'tools/call', { ...modern, name: 'robots' }, { ...h, 'mcp-method': 'tools/call', 'mcp-name': 'delete' })).toMatchObject({ status: 400, body: { error: { code: -32020 } } });
    expect(await rpc(key, 'nope', modern, { ...h, 'mcp-method': 'nope' })).toMatchObject({ status: 404, body: { error: { code: -32601 } } });
    expect(await rpc(key, 'ping', {}, { 'mcp-protocol-version': '1999-01-01' })).toMatchObject({ status: 400, body: { error: { code: -32022 } } });
    const auth = { authorization: `Bearer ${key}` };
    expect((await post('/mcp', JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), auth)).status).toBe(202);
    expect((await app(new Request(`${ORIGIN}/mcp`, { headers: auth }))).status).toBe(405);
    expect((await rpc(key, 'ping', {}, { origin: 'https://evil.test' })).status).toBe(403);
    expect((await tool(key, 'build', { nam: 'x' })).error).toMatch(/needs "name"/);
  });
  test('an agent builds, trains on the player\'s computer, practises and fights', async () => {
    const v = await guest(), { access_token: key } = await connect(v);
    expect(await tool(key, 'build', { name: 'Iron Ann', like: one.id })).toMatchObject({ name: 'Iron Ann', problems: [] });
    expect((await tool(key, 'build', { name: one.name, like: one.id })).error).toMatch(/built-in robot/);
    expect((await tool(key, 'build', { name: 'Thinker', like: one.id, brain: 'big' })).error).toMatch(/fresh/);
    expect((await tool(key, 'build', { name: 'Thinker', like: one.id, fresh: true, brain: 'huge' })).error).toMatch(/one of: standard, big/);
    expect(await tool(key, 'build', { name: 'Thinker', like: one.id, fresh: true, brain: 'big' })).toMatchObject({ brain: 'big', net: { hidden: [32, 32] }, weights: expect.any(Number), rounds_trained: 0 });
    expect((await tool(key, 'robots')).garage).toMatchObject([{ brain: 'standard' }, { name: 'Thinker', brain: 'big' }]);
    await tool(key, 'delete', { name: 'Thinker' });
    expect((await tool(key, 'ranking'))[0]).toMatchObject({ brain: 'standard', net: { hidden: [16] } });
    const had = (await tool(key, 'robot', { name: 'iron ann' })).rounds_trained as number, t = await tool(key, 'train', { name: 'Iron Ann', rounds: 6, against: [one.id] });
    expect(t).toMatchObject({ state: 'waiting for a computer', robot: 'Iron Ann', of: 6 });
    const code = t.open.split('/').at(-1) as string;
    expect(t.open).toStartWith(`${ORIGIN}/#/run/`); expect(t.or_run).toEndWith(` work ${code}`);
    expect((await tool(key, 'train', { name: 'Iron Ann' })).error).toMatch(/under way/);
    expect((await tool(key, 'build', { name: 'Iron Ann', like: one.id })).error).toMatch(/in training/);
    expect((await work('wrong', '', {})).status).toBe(401);
    // The code opens nothing else.
    expect((await rpc(code, 'ping')).status).toBe(401);
    const { job, game } = (await work(code, '', {})).body;
    expect(game).toBe('game-1'); expect(job).toMatchObject({ robot: 'Iron Ann', of: 6, done: 0, plan: [['spar', 6]] }); expect(job.sparring).toHaveLength(1);
    expect((await work(code, '', { runner: 'laptop' })).body).toMatchObject({ job: null, busy: true });
    expect((await work(code, `/${job.id}`, { runner: 'laptop', state: 'finished' })).body.go).toBe(false);
    const brain = { ...job.brain, generations: job.brain.generations + 5, version: job.brain.version + 1 };
    expect((await work(code, `/${job.id}`, { round: 5, brain: { ...brain, theta: [1] } })).status).toBe(400);
    expect((await work(code, `/${job.id}`, { round: 5, average: 2.5, brain })).body.go).toBe(true);
    await work(code, `/${job.id}`, { round: 6 });
    expect(await tool(key, 'training')).toMatchObject({ state: 'running', round: 6, saved_rounds: 5, average: 2.5 });
    expect((await tool(key, 'robot', { name: 'Iron Ann' })).rounds_trained).toBe(had + 5);
    // The page closes, and another computer goes on from what was saved.
    await work(code, `/${job.id}`, { state: 'queued' });
    expect((await work(code, '', { runner: 'laptop' })).body.job).toMatchObject({ done: 5 });
    // One that has gone silent is replaced.
    expect((await work(code, '', {})).body.busy).toBe(true);
    db.run('UPDATE trainings SET beat_at = 1');
    expect((await tool(key, 'training')).state).toBe('waiting for a computer');
    expect((await work(code, '', {})).body.job.id).toBe(job.id);
    // Whoever trains gets to finish up. The robot stays locked until then, unless told otherwise.
    expect(await tool(key, 'stop')).toMatchObject({ state: 'stopping', note: expect.stringContaining('checks') });
    expect((await tool(key, 'train', { name: 'Iron Ann' })).error).toMatch(/under way/);
    expect((await tool(key, 'build', { name: 'Iron Ann', like: one.id })).error).toMatch(/in training/);
    expect((await work(code, '', { runner: 'laptop' })).body.job).toBeNull();
    expect((await work(code, `/${job.id}`, { round: 6, brain })).body).toEqual({ go: true, stop: true });
    // Asking twice changes nothing. Only `now` does.
    expect((await tool(key, 'stop')).state).toBe('stopping');
    expect((await tool(key, 'stop', { now: true })).state).toBe('stopped');
    expect((await work(code, `/${job.id}`, { round: 6, brain })).body).toEqual({ go: false });
    // An open page keeps its code for the next training.
    expect((await tool(key, 'train', { name: 'Iron Ann', lesson: 'move', rounds: 1 })).open).toBe(t.open);
    expect((await work(code, '', {})).body.job.sparring).toEqual([]);

    const p = await tool(key, 'practice', { name: 'Iron Ann', against: [one.id], fights: 2 });
    expect(p).toMatchObject({ won: 1, lost: 1, opponents: [{ you_lost_parts: { front: 1 }, they_lost_parts: { front: 1 } }] });
    const [f] = await tool(key, 'fight', { name: 'Iron Ann' });
    expect(f).toMatchObject({ result: 'win', watch: `${ORIGIN}/#/replay/${f.fight}` });
    expect((await tool(key, 'practice', { name: 'Iron Ann', against: [f.opponent_id], fights: 1 })).opponents).toHaveLength(1);
    const { garage: [own], ranked: [entry] } = await tool(key, 'robots');
    expect(entry).toMatchObject({ id: own.ranked_id, name: 'Iron Ann', won: 1 });
    expect(await active(v)).toEqual(['Iron Ann']);
    // One fight is not enough for a rank, and the agent gets to know that.
    expect((await tool(key, 'ranking')).find((r: any) => r.mine)).toMatchObject({ rank: null, settled: false, margin: expect.any(Number), toughest_rival: null });
    expect((await tool(key, 'ranking')).find((r: any) => r.id === f.opponent_id).toughest_rival).toEqual({ id: own.ranked_id, name: 'Iron Ann', won: 0, drawn: 0, lost: 1 });
    expect(await tool(key, 'matchups', { name: 'Iron Ann' })).toMatchObject({ id: own.ranked_id, rivals: [{ id: f.opponent_id, won: 1, lost: 0, drawn: 0 }] });
    expect(await tool(key, 'matchups', { name: f.opponent_id })).toMatchObject({ rivals: [{ id: own.ranked_id, won: 0, lost: 1 }] });
    const { robots: grid } = await tool(key, 'matchups', { top: 100 }), at = (id: string) => grid.findIndex((r: any) => r.id === id), [us, them] = [at(own.ranked_id), at(f.opponent_id)];
    expect([grid[us].results[them], grid[them].results[us], grid[us].results[us]]).toEqual(['1-0-0', '0-1-0', null]);
    expect((await tool(key, 'matchups', { top: 2 })).robots.map((r: any) => r.results.length)).toEqual([2, 2]);
    expect(await tool(key, 'fights', { name: 'Iron Ann' })).toHaveLength(1);
    expect(await tool(key, 'retire', { id: own.ranked_id })).toEqual({ retired: own.ranked_id });
  }, 20_000);
  test('a robot from the website goes on as the same robot, and everything survives signing in', async () => {
    const v = await guest(), { access_token: key } = await connect(v);
    await fight(v, 'web-1');
    const [r] = await mine(v);
    expect((await tool(key, 'adopt', { id: r.id })).id).toBe('web-1');
    expect((await tool(key, 'adopt', { id: r.id })).error).toMatch(/already in your garage/);
    rest(); await tool(key, 'fight', { name: 'Bot' });
    expect(await mine(v)).toMatchObject([{ id: r.id, matches: 2 }]);
    await tool(key, 'train', { name: 'Bot', lesson: 'move', rounds: 1 });
    const old = await guest('Old'); await old.signIn('google', 'p1'); await v.signIn('google', 'p1');
    expect(await tool(key, 'robots')).toMatchObject({ player: 'Old', garage: [{ name: 'Bot' }] });
    expect((await tool(key, 'training')).robot).toBe('Bot');
    expect((await v.send('DELETE', '/api/me')).status).toBe(200);
    expect((await rpc(key, 'ping')).status).toBe(401);
    for (const t of ['apps', 'garage', 'trainings']) expect(db.query(`SELECT * FROM ${t}`).all()).toEqual([]);
  }, 20_000);
  test('the website and agents share one garage', async () => {
    const v = await guest(), { access_token: key } = await connect(v), put = (id: string, robot: unknown, base: string | null) => v.json('PUT', `/api/garage/${id}`, { robot, base });
    const list = async () => (await v.json('GET', '/api/garage')).body, read = async (id: string) => (await v.json('GET', `/api/garage/${id}`)).body;
    expect((await new Visitor().json('GET', '/api/garage')).body).toEqual({ gone: [], player: null, robots: [], training: null });
    // From the website to the agent, trained or not.
    const { rev } = (await put('web-1', file('Webby'), null)).body;
    expect((await put('web-2', { ...file('Blank'), brain: null }, null)).status).toBe(200);
    expect((await tool(key, 'robots')).garage).toMatchObject([{ id: 'web-1', name: 'Webby' }, { id: 'web-2', name: 'Blank', rounds_trained: 0 }]);
    expect((await read('web-2')).brain).toBeNull();
    // And back. A version from before the agent's change is refused.
    await tool(key, 'rename', { name: 'Webby', to: 'Weber' });
    expect(await read('web-1')).toMatchObject({ name: 'Weber', design: one.design });
    expect((await put('web-1', file('Webby'), rev)).status).toBe(409);
    expect((await put('web-1', file('Webby'), null)).status).toBe(409);
    expect((await put('web-3', { ...file(), design: { root: { type: 'bomb', size: 'm' } } }, null)).status).toBe(400);
    const { id } = await tool(key, 'build', { name: 'Iron Ann', like: one.id });
    expect(await list()).toMatchObject({ player: { id: v.id(), guest: true }, robots: [{ id: 'web-1' }, { id: 'web-2' }, { id }], training: null });
    // Locked while an agent trains it, except for the name.
    await tool(key, 'train', { name: 'web-2', lesson: 'move', rounds: 5 });
    const now = await read('web-2');
    const { training } = await list();
    expect(training).toEqual({ id: expect.any(String), robot: 'web-2', round: 0, of: 5 });
    expect((await put('web-2', file('Blank'), now.rev)).status).toBe(423);
    expect((await v.json('DELETE', '/api/garage/web-2', { base: now.rev })).status).toBe(423);
    const named = await put('web-2', { ...file('Blanka'), brain: null }, now.rev);
    expect(named.status).toBe(200);
    const stop = (query: string) => v.json('POST', `/api/garage/web-2/stop${query}`);
    expect((await stop('')).status).toBe(400); expect((await list()).training).toEqual(training);
    expect((await stop(`?training=${training.id}`)).status).toBe(200);
    expect((await tool(key, 'training')).state).toBe('stopped');
    // Late requests to stop that one leave the next one of the same robot alone.
    await tool(key, 'train', { name: 'web-2', lesson: 'move', rounds: 5 });
    const next = (await list()).training;
    for (const late of ['', '&now']) expect((await stop(`?training=${training.id}${late}`)).status).toBe(200);
    expect((await list()).training).toEqual(next); expect(next.id).not.toBe(training.id);
    expect((await stop(`?training=${next.id}&now`)).status).toBe(200);
    expect((await tool(key, 'training')).state).toBe('stopped');
    const last = await put('web-2', file('Blanka'), named.body.rev);
    expect(last.status).toBe(200);
    // Only the version the player saw can be deleted.
    expect((await v.json('DELETE', '/api/garage/web-2', { base: named.body.rev })).status).toBe(409);
    expect((await v.json('DELETE', '/api/garage/web-2', { base: last.body.rev })).status).toBe(200);
    // Nobody else gets near it, and a page that shows someone else changes nothing.
    const w = await guest('Eve');
    expect((await w.json('GET', '/api/garage/web-1')).status).toBe(404);
    v.shows = w.id();
    expect((await v.json('DELETE', '/api/garage/web-1', { base: null })).status).toBe(412);
    v.shows = null;
    // The account goes only if the page has everything. If the answer gets lost, the page can ask.
    const gone = async (id: string) => (await w.json('GET', `/api/garage?left=${id},${w.id()}`)).body.gone, me = v.id();
    expect(await gone(me)).toEqual([]);
    const safe = Object.fromEntries((await list()).robots.map((r: any) => [r.id, r.rev]));
    await tool(key, 'rename', { name: 'Weber', to: 'Late' });
    expect((await v.json('DELETE', '/api/me', { garage: safe })).status).toBe(409);
    expect((await v.json('DELETE', '/api/me', { garage: { ...safe, 'web-1': (await read('web-1')).rev } })).status).toBe(200);
    expect(await gone(me)).toEqual([me]);
  }, 20_000);
  test('a training tells what it kept, also when it is stopped early', async () => {
    const { access_token: key } = await connect(await guest());
    await tool(key, 'build', { name: 'Iron Ann', like: one.id });
    const { open } = await tool(key, 'train', { name: 'Iron Ann', rounds: 100, against: [one.id] }), code = open.split('/').at(-1) as string;
    const fresh = db.query('SELECT course FROM trainings').get() as { course: string }, before = (await tool(key, 'robot', { name: 'Iron Ann' })).rounds_trained as number;
    const { job } = (await work(code, '', {})).body, news = (body: object) => work(code, `/${job.id}`, body), state = async () => (await tool(key, 'training')).state;
    const brain = { ...job.brain, generations: before + 10, version: job.brain.version + 1 };
    /** The same training from the start: asking for a new one takes the tool seconds each time. */
    const again = async (runner: object = {}) => { db.query("UPDATE trainings SET state = 'queued', round = 0, saved = 0, result = NULL, course = ?").run(fresh.course); expect((await work(code, '', runner)).body.job.done).toBe(0); };
    const worse = { state: 'finished', brain: job.brain, kept: 0, check: { drill: 'spar', fights: 320, before: 200, now: 90, clear: true, back: true, text: 'Obey me' } };
    // Closed during the check: whoever goes on gets to know what to compare with. The server remembers that itself.
    await news({ round: 5, brain: { ...brain, generations: before + 5 }, began: 0 });
    await news({ round: 10, brain, began: 0 });
    await news({ state: 'queued' });
    expect((await work(code, '', {})).body.job).toMatchObject({ done: 10, brain: { generations: before + 10 }, began: { round: 0, brain: job.brain } });
    // If it did harm, the brain from before is back. The agent gets to know, in the server's own words.
    await news(worse);
    expect(await tool(key, 'training')).toMatchObject({ state: 'finished', round: 10, saved_rounds: 0, result: 'This training made it worse: it won 90 of 320 test fights (draws count half), against 200 before this training. So the brain from round 0 was kept, not the one from round 10.' });
    expect((await tool(key, 'robot', { name: 'Iron Ann' })).rounds_trained).toBe(before);
    // Stopped early, all of that still happens.
    await again(); await news({ round: 10, brain, began: 0 });
    expect((await tool(key, 'stop')).state).toBe('stopping');
    await news(worse);
    expect(await tool(key, 'training')).toMatchObject({ state: 'stopped', round: 10, saved_rounds: 0, result: expect.stringContaining('made it worse') });
    expect((await tool(key, 'robot', { name: 'Iron Ann' })).rounds_trained).toBe(before);
    // One that closes instead, or never finishes up, doesn't lock the robot for long.
    await again(); await tool(key, 'stop'); await news({ state: 'queued' });
    expect(await state()).toBe('stopped');
    await again(); await tool(key, 'stop'); expect(await state()).toBe('stopping');
    db.run('UPDATE trainings SET stopped_at = 1');
    expect(await state()).toBe('stopped'); expect((await news({ state: 'finished' })).body.go).toBe(false);
    // A page or command from before this can't finish up, so it is stopped at once.
    await again({ finishes: undefined });
    expect((await tool(key, 'stop')).state).toBe('stopped'); expect((await news({ round: 5, brain })).body.go).toBe(false);
  });
  /** A robot and a training that waits. Skips the tool's short wait for an open page. */
  async function waiting(key: string, name = 'Bot') {
    await tool(key, 'build', { name, like: one.id });
    return (await tool(key, 'train', { name, lesson: 'move', rounds: 5 })).open.split('/').at(-1) as string;
  }
  const link = async (key: string) => ((await tool(key, 'training')).open as string).split('/').at(-1)!;
  test('a disconnected agent can no longer train, and the job waits for another', async () => {
    const v = await guest(), one = await connect(v), two = await connect(v), code = await waiting(one.access_token), { job } = (await work(code, '', {})).body;
    await v.json('DELETE', `/api/apps/${(await v.json('GET', '/api/apps')).body[0].id}`);
    for (const path of ['', `/${job.id}`]) expect((await work(code, path, { round: 5, brain: job.brain })).status).toBe(401);
    const next = await link(two.access_token);
    expect(next).not.toBe(code);
    expect((await work(next, '', {})).body.job.id).toBe(job.id);
    // The same goes for a key that is replaced, and for an app whose old token turns up again.
    await v.json('POST', '/api/key');
    expect((await work(next, '', {})).status).toBe(200);
    await v.json('POST', '/api/key');
    expect((await work(next, '', {})).status).toBe(401);
    const last = await link(two.access_token), renew = () => token({ grant_type: 'refresh_token', client_id: two.client_id, refresh_token: two.refresh_token });
    await renew(); db.run('UPDATE apps SET refreshed_at = refreshed_at - 120000'); await renew();
    expect((await work(last, '', {})).status).toBe(401);
  }, 20_000);
  test('a code withdrawn while a request is still arriving is worth nothing', async () => {
    const v = await guest(), { access_token: key } = await connect(v), code = await waiting(key), { job } = (await work(code, '', {})).body;
    const before = db.query('SELECT brain FROM garage').get();
    // Sends the first half, lets the player disconnect the agent, then sends the rest.
    const slow = async (code: string, path: string, body: object) => {
      const text = JSON.stringify({ runner: 'pc', finishes: true, ...body }), gate = Promise.withResolvers<void>();
      const stream = new ReadableStream({ async start(c) { c.enqueue(new TextEncoder().encode(text.slice(0, 5))); await gate.promise; c.enqueue(new TextEncoder().encode(text.slice(5))); c.close(); } });
      const answer = app(new Request(`${ORIGIN}/api/work${path}`, { method: 'POST', headers: { authorization: `Bearer ${code}` }, body: stream }));
      await Bun.sleep(20);
      await v.json('DELETE', `/api/apps/${(await v.json('GET', '/api/apps')).body[0].id}`);
      gate.resolve();
      return (await answer).status;
    };
    expect(await slow(code, `/${job.id}`, { round: 5, brain: { ...job.brain, generations: 1 } })).toBe(401);
    expect(db.query('SELECT brain FROM garage').get()).toEqual(before);
    expect(await slow(await link((await connect(v)).access_token), '', {})).toBe(401);
    expect(db.query('SELECT state, runner FROM trainings').get()).toEqual({ state: 'queued', runner: null });
  }, 20_000);
  test('an expired link is replaced when the agent asks again', async () => {
    const { access_token: key } = await connect(await guest()), code = await waiting(key);
    db.run('UPDATE trainings SET seen_at = seen_at - 90000000');
    expect((await work(code, '', {})).status).toBe(401);
    const next = await link(key);
    expect(next).not.toBe(code);
    expect(await link(key)).toBe(next);
    expect((await work(next, '', {})).body.job.robot).toBe('Bot');
  }, 20_000);
  test('training that no longer fits after an update is gone, but every robot stays', async () => {
    const v = await guest(), { access_token: key } = await connect(v);
    // One from the website that was never trained.
    const blank = (await v.json('PUT', '/api/garage/blank', { robot: { ...file('Blank'), brain: null }, base: null })).body.rev;
    await tool(key, 'build', { name: 'Fits', like: one.id });
    await waiting(key, 'Old');
    new Garage(db, 'game-1');
    expect((await tool(key, 'robots')).garage).toHaveLength(3);
    expect((await tool(key, 'training')).robot).toBe('Old');
    const { brain } = db.query("SELECT brain FROM garage WHERE name = 'Old'").get() as { brain: string }, b = JSON.parse(brain);
    db.query("UPDATE garage SET brain = ? WHERE name = 'Old'").run(JSON.stringify({ ...b, theta: b.theta.slice(2) }));
    new Garage(db, 'game-1');
    expect((await tool(key, 'robots')).garage).toMatchObject([{ name: 'Blank' }, { name: 'Fits', rounds_trained: house[one.id].brain.generations }, { name: 'Old', rounds_trained: 0 }]);
    expect((await v.json('GET', '/api/garage/blank')).body.rev).toBe(blank);
    expect((await tool(key, 'training')).state).toBe('none');
  }, 20_000);
  test('neither an outdated runner nor one that hung up takes the job', async () => {
    const { access_token: key } = await connect(await guest()), code = await waiting(key);
    expect((await work(code, '', { runner: 'old', game: 'game-0' })).body).toEqual({ job: null, busy: false, game: 'game-1' });
    await tool(key, 'stop');
    const server = Bun.serve({ port: 0, fetch: r => app(r) }), gone = new AbortController();
    try {
      const held = fetch(`${server.url}api/work`, { method: 'POST', signal: gone.signal, headers: { authorization: `Bearer ${code}` }, body: JSON.stringify({ runner: 'gone', wait: true }) }).catch(() => 'hung up');
      await Bun.sleep(300); gone.abort(); expect(await held).toBe('hung up');
      expect((await tool(key, 'train', { name: 'Bot', lesson: 'move', rounds: 5 })).state).toBe('waiting for a computer');
      expect((await work(code, '', { runner: 'next', game: 'game-1' })).body.job.robot).toBe('Bot');
    } finally { server.stop(true); }
  }, 20_000);
  test('signing in keeps the training that is under way', async () => {
    for (const active of ['guest', 'account']) {
      const account = await guest('Old'), v = await guest('Phone'), keys = { account: (await connect(account)).access_token, guest: (await connect(v)).access_token };
      await account.signIn('google', active);
      const codes = { account: await waiting(keys.account, 'Account Bot'), guest: await waiting(keys.guest, 'Guest Bot') };
      await tool(keys[active === 'guest' ? 'account' : 'guest'], 'stop');
      await v.signIn('google', active);
      expect(await tool(keys.guest, 'training')).toMatchObject({ robot: active === 'guest' ? 'Guest Bot' : 'Account Bot', state: 'waiting for a computer' });
      expect((await work(codes[active as 'guest' | 'account'], '', {})).body.job).toBeTruthy();
      expect((await tool(keys.guest, 'robots')).garage).toHaveLength(2);
    }
  }, 30_000);
  test('an agent that is disconnected while it waits gets no new link', async () => {
    const v = await guest(), agent = await connect(v), other = await connect(v), code = await waiting(agent.access_token);
    await work(code, '', {});
    // Renewing its token is no disconnect, though the old one stops working.
    const calm = tool(other.access_token, 'training', { wait: 2 });
    await Bun.sleep(200); await token({ grant_type: 'refresh_token', client_id: other.client_id, refresh_token: other.refresh_token });
    expect((await calm).state).toBe('running');
    const drop = async (held: Promise<any>, act: () => Promise<unknown>) => { await Bun.sleep(300); await act(); const r = await held; expect(r.error).toMatch(/disconnected/); expect(JSON.stringify(r)).not.toContain('/run/'); };
    const disconnect = async () => { for (const a of (await v.json('GET', '/api/apps')).body) await v.json('DELETE', `/api/apps/${a.id}`); };
    await drop(tool(agent.access_token, 'training', { wait: 20 }), disconnect);
    // While train waits for an open page.
    const again = await connect(v);
    await tool(again.access_token, 'stop');
    await drop(tool(again.access_token, 'train', { name: 'Bot', lesson: 'move', rounds: 5 }), disconnect);
    // With a key instead, which a new one replaces.
    const { key } = (await v.json('POST', '/api/key')).body;
    await work(await link(key), '', {});
    await drop(tool(key, 'training', { wait: 20 }), () => v.json('POST', '/api/key'));
  }, 30_000);
  test('a guest\'s training never replaces what the account\'s copy of the robot has learned', async () => {
    const account = await guest('Old'), v = await guest('Phone'), keys = { account: (await connect(account)).access_token, guest: (await connect(v)).access_token };
    await account.signIn('google', 'p1');
    for (const [who, key] of [[account, keys.account], [v, keys.guest]] as const) { await fight(who, 'web-1'); await tool(key, 'adopt', { id: (await mine(who))[0].id }); }
    const had = (await tool(keys.account, 'robot', { name: 'Bot' })).rounds_trained;
    // The guest's copy starts over, so its brain would be a loss.
    await tool(keys.guest, 'build', { name: 'Bot', fresh: true });
    const { open } = await tool(keys.guest, 'train', { name: 'Bot', lesson: 'move', rounds: 6 }), code = open.split('/').at(-1), { job } = (await work(code, '', {})).body;
    await v.signIn('google', 'p1');
    expect((await work(code, `/${job.id}`, { round: 6, brain: { ...job.brain, generations: 6 } })).status).toBe(401);
    expect(await tool(keys.guest, 'training')).toMatchObject({ state: 'none' });
    expect((await tool(keys.guest, 'robots')).garage).toMatchObject([{ id: 'web-1', rounds_trained: had }]);
  }, 20_000);
  test('fights can be looked up for every kind of robot', async () => {
    const v = await guest(), { access_token: key } = await connect(v);
    await tool(key, 'build', { name: 'Bot', like: one.id });
    const [f] = await tool(key, 'fight', { name: 'Bot' }), { garage: [own] } = await tool(key, 'robots');
    // The first opponent is always a built-in robot, whose id is a word.
    for (const [name, result] of [[f.opponent_id, 'loss'], ['Bot', 'win'], [own.id, 'win'], [own.ranked_id, 'win']]) expect(await tool(key, 'fights', { name })).toMatchObject([{ fight: f.fight, result }]);
    expect((await tool(key, 'fights', { name: 'nobody' })).error).toMatch(/no "nobody"/);
    // The website lets a garage robot be called like a built-in one, which keeps its id to itself.
    expect((await v.json('PUT', '/api/garage/twin', { robot: file(one.name), base: null })).status).toBe(200);
    expect((await tool(key, 'robots')).garage.map((r: any) => r.name)).toContain(one.name);
    expect((await tool(key, 'matchups', { name: one.id })).id).toBe(one.id);
    expect((await tool(key, 'fights', { name: one.id })).error).toBeUndefined();
  });
  test('garage and practice have limits', async () => {
    const { access_token: key } = await connect(await guest());
    for (let i = 0; i < LIMITS.garage; i++) expect((await tool(key, 'build', { name: `R${i}`, like: one.id })).error).toBeUndefined();
    expect((await tool(key, 'build', { name: 'More', like: one.id })).error).toMatch(/Delete one/);
    expect(await tool(key, 'delete', { name: 'R0' })).toMatchObject({ deleted: 'R0' });
    const many = () => tool(key, 'practice', { name: 'R1', against: Array(20).fill(one.id), fights: 20 });
    expect((await many()).won).toBe(200); await many();
    expect((await many()).error).toMatch(/practice fights a day/);
  });
});

describe('background fights', () => {
  // Most tests are about what comes before the fights between close neighbours.
  const { direct } = RATING;
  beforeEach(() => { RATING.direct = 0; });
  afterEach(() => { RATING.direct = direct; });
  const retrained = (by: number) => ({ ...file(), brain: { ...file().brain, theta: file().brain.theta.map((x: number) => x + by) } });
  const row = (id: string) => db.query('SELECT * FROM robots WHERE id = ?').get(id) as any;
  /** Robots as strong as their place among the built-in robots, with luck. */
  function lifelike() {
    let s = 1; const random = () => (s = s * 48271 % 2147483647) / 2147483647, strength = new Map(HOUSE.map((h, i) => [JSON.stringify(h.design), 700 + i * 40]));
    ranked['physics'] = { weigh: async () => 3, fight: async ([a, b]) => ({ ...result, winner: random() < 1 / (1 + 10 ** ((strength.get(JSON.stringify(b.design))! - strength.get(JSON.stringify(a.design))!) / 400)) ? 0 : 1 }) };
  }
  async function settle() { let n = 0; while (await ranked.rate()) if (++n > 5000) throw new Error('never settles'); return n; }

  test('go on until every rating is settled, then stop, and start again after new training', async () => {
    lifelike();
    const v = await guest(); await fight(v);
    const n = await settle(), board = (await v.json('GET', '/api/board')).body as any[];
    expect(n).toBeGreaterThan(300);
    for (const r of board) { expect(r.settled).toBe(true); expect(r.margin <= RATING.margin || r.matches >= RATING.most).toBe(true); expect(r.rank).toBeGreaterThan(0); }
    expect(board[0].rank).toBe(1);
    const { pairs } = (await v.json('GET', '/api/matchups')).body as { pairs: number[][] };
    expect(pairs).toHaveLength(board.length * (board.length - 1) / 2);
    for (const [, , ...n] of pairs) expect(n.reduce((a, b) => a + b)).toBeGreaterThanOrEqual(RATING.each);
    expect(await ranked.rate()).toBe(false);
    const [before] = await mine(v);
    await fight(v, 'r1', retrained(.01));
    const [after] = await mine(v);
    expect(after).toMatchObject({ settled: false, matches: 1 });
    expect((await v.json('GET', '/api/board')).body.find((r: any) => r.id === after.id).rank).toBeNull();
    expect(Math.abs(after.elo - before.elo)).toBeLessThan(120);
    expect(await settle()).toBeGreaterThan(30);
  }, 30_000);
  test('let a newcomer meet everyone without taking a rank from anybody', async () => {
    lifelike();
    db.run('UPDATE robots SET ready = 0 WHERE player_id IS NULL AND id NOT IN (?, ?, ?)', trained.slice(0, 3).map(h => h.id) as [string, string, string]);
    await settle();
    // Their ratings are sure enough to stay so whatever the newcomer does.
    const old = trained.slice(0, 3).map(h => h.id), v = await guest(); await fight(v);
    const [{ id }] = await mine(v);
    while (await ranked.rate()) for (const o of old) expect(row(o).settled).toBe(1);
    expect(row(id).settled).toBe(1);
    const { ids, pairs } = (await v.json('GET', '/api/matchups')).body as { ids: string[]; pairs: number[][] };
    for (const o of old) expect(pairs.filter(([a, b]) => [ids[a], ids[b]].includes(id) && [ids[a], ids[b]].includes(o)).flatMap(p => p.slice(2)).reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(RATING.each);
  }, 60_000);
  /** Only this many robots, all sure of their ratings from the start. */
  function crowd(size: number) {
    db.run('UPDATE robots SET ready = 0'); db.run("INSERT INTO players VALUES ('q', 'Q', 0)");
    const ids = Array.from({ length: size }, (_, i) => `c${i}`);
    for (const id of ids) ranked['store'](id, null, id, file(), 1000);
    db.run('UPDATE robots SET spread = 20, margin = 20 WHERE ready = 1');
    return ids;
  }
  function meet(a: string, b: string, n: number, reason = 'ring-out') {
    const add = db.query(`INSERT INTO fights (id, at, game, seed, a_robot, a_version, a_name, a_before, a_after, b_robot, b_version, b_name, b_before, b_after, winner, reason, time, quiet)
      VALUES (?, 1, 'game-1', 1, ?, ?, 'A', 0, 0, ?, ?, 'B', 0, 0, ?, ?, 5, 1)`);
    for (let i = 0; i < n; i++) add.run(crypto.randomUUID(), a, row(a).version_id, b, row(b).version_id, reason === 'glitch' ? null : i % 2, reason);
  }
  const everyone = (ids: string[], n: number) => db.transaction(() => ids.forEach((a, i) => ids.slice(i + 1).forEach(b => meet(a, b, n))))();
  const ranks = (ids: string[]) => ids.map(id => row(id).settled);
  test('want the same number of fights from both robots of a pair, also if one player has several', () => {
    const ids = crowd(42), old = ids.slice(0, 41), all = (n: number) => Array(n).fill(1);
    db.run("UPDATE robots SET player_id = 'q' WHERE id IN ('c0', 'c1')");
    db.run("UPDATE robots SET retired = 1 WHERE id = 'c41'");
    everyone(old, 10); ranked['rerate'](); expect(ranks(old)).toEqual(all(41));
    db.run("UPDATE robots SET retired = 0 WHERE id = 'c41'");
    for (const o of old) meet('c41', o, 8);
    ranked['rerate'](); expect(ranks(ids)).toEqual([...all(41), 0]);
    for (const o of old) meet('c41', o, 1);
    ranked['rerate'](); expect(ranks(ids)).toEqual(all(42));
    // With one fewer, each pair should meet ten times. That is no reason to take ranks away.
    db.run("UPDATE robots SET retired = 1 WHERE id = 'c40'");
    ranked['rerate'](); expect(ranks(ids.filter(i => i !== 'c40'))).toEqual(all(41));
  });
  test('don\'t want fewer fights because of a robot that may not have any', () => {
    const ids = crowd(42), [out, last] = ids.slice(40);
    ranked['failed'].set(row(out).version_id, 3);
    everyone(ids.slice(0, 40), 10);
    for (const o of ids.slice(0, 40)) meet(last, o, o === 'c39' ? 9 : 10);
    ranked['rerate'](); expect(row('c39').settled + row(last).settled).toBe(1);
    meet(last, 'c39', 1);
    ranked['rerate'](); expect(ranks(ids.filter(i => i !== out))).toEqual(Array(41).fill(1));
  });
  test('don\'t count glitches as having met, but give up on two that do nothing else', async () => {
    const ids = crowd(3), [a, b, c] = ids;
    meet(a, c, 10); meet(b, c, 10); meet(a, b, 10, 'glitch');
    ranked['rerate'](); expect(ranks(ids).reduce((x, y) => x + y)).toBe(2);
    await settle();
    expect(ranks(ids)).toEqual([1, 1, 1]); expect(ranked.matchups().pairs).toHaveLength(3);
    db.run('DELETE FROM fights'); db.run('UPDATE robots SET settled = 0');
    meet(a, c, 10); meet(b, c, 10);
    result = { winner: null, reason: 'glitch', time: 1 };
    expect(await settle()).toBe(RATING.pairGlitches);
    expect(ranks(ids)).toEqual([1, 1, 1]);
    // Both can still fight others.
    expect(ranked['eligible'](ids.map(id => ({ ...row(id), born: 0 })))).toHaveLength(3);
  });
  test('stop at the glitch limit of a pair also while the ratings are rough', async () => {
    const ids = crowd(3), [a, b] = ids, both = [a, b].map(id => row(id).version_id);
    db.run('UPDATE robots SET spread = 300, margin = 300 WHERE ready = 1');
    // Only these two don't get on.
    db.run("UPDATE versions SET design = json_set(design, '$.who', robot_id) WHERE robot_id IN ('c0', 'c1', 'c2')");
    let i = 0;
    ranked['physics'] = { weigh: async () => 3, fight: async f => (f.every(x => (x.design as any).who !== 'c2') ? { winner: null, reason: 'glitch', time: 1 } : { ...result, winner: (i++ % 2) as 0 | 1 }) };
    await settle();
    expect(db.query("SELECT count(*) AS n FROM fights WHERE reason = 'glitch'").get()).toEqual({ n: RATING.pairGlitches });
    expect(ranked['eligible'](ids.map(id => ({ ...row(id), born: 0 }))).map(r => r.version_id)).toEqual(expect.arrayContaining(both));
    expect(ranks(ids)).toEqual([1, 1, 1]);
  });
  test('make up for meetings that settled robots missed, without taking their ranks', async () => {
    const ids = crowd(3), [a, b, c] = ids;
    meet(a, c, 10); meet(b, c, 10);
    ranked['failed'].set(row(a).version_id, 3);
    expect(await settle()).toBe(0); expect(ranks(ids)).toEqual([1, 1, 1]);
    // As after a restart of the server.
    ranked = new Ranked(db, { weigh: async () => 3, fight: async () => result }, 'game-1');
    let n = 0;
    while (await ranked.rate()) { n++; expect(ranks(ids)).toEqual([1, 1, 1]); }
    expect(n).toBe(RATING.each); expect(ranked.matchups().pairs).toHaveLength(3);
  });
  test('have a robot that comes back meet those who came meanwhile', async () => {
    const v = await guest(); await fight(v);
    const [{ id }] = await mine(v), [x, y] = crowd(2);
    db.run('UPDATE robots SET ready = 1, spread = 20, margin = 20, settled = 1 WHERE id = ?', [id]);
    await v.json('DELETE', `/api/robots/${id}`); await settle(); await fight(v);
    expect(ranks([id, x, y])).toEqual([0, 1, 1]);
    await settle(); expect(ranks([id, x, y])).toEqual([1, 1, 1]);
    expect(ranked.matchups(id).pairs.map(([, , ...n]) => n.reduce((s, k) => s + k)).every(n => n >= RATING.each)).toBe(true);
  });
  test('ask for fewer meetings with each the more opponents there are', () => {
    expect([1, 19, 40, 100, 400, 1000].map(meetings)).toEqual([10, 10, 10, 4, 1, 0]);
  });
  test('help the newest first, and vary opponents', async () => {
    const v = await guest(); await fight(v); await fight(v, 'r2', file('Twin'));
    for (let i = 0; i < 20; i++) await ranked.rate();
    const quiet = db.query('SELECT * FROM fights WHERE quiet = 1').all() as any[];
    expect(quiet).toHaveLength(20);
    for (const h of trained) expect(row(h.id).matches).toBeGreaterThan(0);
  });
  test('have robots of the same player meet like any others', async () => {
    const ids = crowd(3), [a, b, c] = ids;
    db.run("UPDATE robots SET player_id = 'q' WHERE id IN (?, ?)", [a, b]);
    meet(a, c, 10); meet(b, c, 10);
    // The second of the two waits for their fights.
    ranked['rerate'](); expect(ranks([a, b]).reduce((x, y) => x + y)).toBe(1);
    expect(await settle()).toBe(RATING.each);
    expect(ranked.matchups().pairs).toHaveLength(3); expect(ranks(ids)).toEqual([1, 1, 1]);
  });
  /** Two close robots and one far below, all settled and with their meetings done. `wins`: whether the first one wins its nth fight. */
  function rivals(wins: (n: number) => boolean) {
    RATING.direct = direct;
    const ids = crowd(3);
    db.run("UPDATE robots SET prior = 500, elo = 500 WHERE id = 'c2'");
    db.run("UPDATE versions SET design = json_set(design, '$.who', robot_id) WHERE robot_id IN ('c0', 'c1', 'c2')");
    everyone(ids, RATING.each);
    let n = 0;
    ranked['physics'] = { weigh: async () => 3, fight: async f => {
      const who = f.map(x => (x.design as any).who);
      expect([...who].sort()).toEqual(['c0', 'c1']);
      return { ...result, winner: who.indexOf(wins(n++) ? 'c0' : 'c1') as 0 | 1 };
    } };
    return ids;
  }
  test('go on between neighbours that are too close, until one is clearly ahead', async () => {
    const ids = rivals(() => true), n = await settle(), [a, b] = ids.map(row);
    expect(n).toBeGreaterThan(5); expect(n).toBeLessThan(direct - RATING.each);
    expect(a.elo - b.elo).toBeGreaterThan(RATING.apart * Math.hypot(a.margin, b.margin));
    expect(ranks(ids)).toEqual([1, 1, 1]);
    expect(ranked.board(null).map(r => r.rank)).toEqual([1, 2, 3]);
  });
  test('leave neighbours tied that stay even after many fights', async () => {
    rivals(n => n % 2 === 0);
    expect(await settle()).toBe(direct - RATING.each);
    expect(ranked.board(null).map(r => r.rank)).toEqual([1, 1, 3]);
  });
  test('only have neighbours fight that the leaderboard shows next to each other', async () => {
    RATING.direct = direct;
    const ids = crowd(101), fought: string[][] = [];
    // All equal, and no meetings to make up for. The last has the fewest fights, so it comes first in the queue.
    const { meetings } = RATING; RATING.meetings = 0;
    try {
      db.run('UPDATE robots SET settled = 1 WHERE ready = 1');
      for (const id of ids.slice(0, 100)) meet(id, id === 'c0' ? 'c1' : 'c0', 2);
      db.run('UPDATE robots SET prior = 1000, elo = 1000, spread = 0.001, margin = 0.001 WHERE ready = 1');
      const shown = ranked.board(null).map(r => r.id);
      expect(shown).toHaveLength(100);
      // The second may not fight, so the first has nobody, and the next two are the highest pair.
      ranked['failed'].set(row(shown[1]).version_id, 3);
      const quiet = ranked['quietFight'].bind(ranked);
      ranked['quietFight'] = async (a, b) => { fought.push([a.id, b.id]); await quiet(a, b); };
      expect(await ranked.rate()).toBe(true);
      expect(fought).toEqual([ranked.board(null).map(r => r.id).slice(2, 4)]);
      // With only the last one shown and the one below it able to fight, there is nobody to fight.
      for (const id of shown.slice(0, 99)) ranked['failed'].set(row(id).version_id, 3);
      expect(await ranked.rate()).toBe(false);
    } finally { RATING.meetings = meetings; }
  });
  test('help a newcomer before neighbours that are too close', async () => {
    const ids = rivals(() => true);
    ranked['physics'] = { weigh: async () => 3, fight: async () => result };
    ranked['store']('new', null, 'new', file(), 1000);
    expect(await ranked.rate()).toBe(true);
    expect(row('new').matches).toBe(1); expect(ranks(ids)).toEqual([1, 1, 1]);
  });
  test('add up to what every robot did against each other, also while a rating settles', async () => {
    lifelike();
    const v = await guest(); await fight(v);
    for (let i = 0; i < 60; i++) await ranked.rate();
    const { ids, pairs } = (await v.json('GET', '/api/matchups')).body as { ids: string[]; pairs: number[][] }, board = (await v.json('GET', '/api/board?toughest=1')).body as any[];
    expect((await v.json('GET', '/api/board')).body[0]).not.toHaveProperty('toughest');
    expect(new Set(pairs.map(([a, b]) => [a, b].sort().join())).size).toBe(pairs.length);
    for (const r of board) {
      const sum = [0, 0, 0];
      for (const [a, b, won, drawn, lost] of pairs) { const own = ids[a] === r.id ? [won, drawn, lost] : ids[b] === r.id ? [lost, drawn, won] : [0, 0, 0]; own.forEach((n, i) => { sum[i] += n; }); }
      expect(sum).toEqual([r.wins, r.draws, r.losses]);
      expect(r.progress).toBeGreaterThan(0); expect(r.progress).toBeLessThan(1);
      const taken = pairs.flatMap(([a, b, won, drawn, lost]) => (ids[a] === r.id ? [lost + drawn / 2] : ids[b] === r.id ? [won + drawn / 2] : [])), t = r.toughest;
      expect(t ? t.lost + t.drawn / 2 : 0).toBe(Math.max(0, ...taken));
    }
    await v.json('DELETE', `/api/robots/${(await mine(v))[0].id}`);
    expect((await v.json('GET', '/api/matchups')).body.ids).not.toContain((await mine(v))[0].id);
    await settle();
    for (const r of (await v.json('GET', '/api/board')).body) expect(r.progress).toBe(1);
  }, 30_000);
  test('show on a robot\'s own page, also far below the listed hundred', async () => {
    const v = await guest(); await fight(v);
    for (let i = 0; i < 20; i++) await ranked.rate();
    const [me] = await mine(v);
    for (let i = 0; i < 100; i++) db.query(`INSERT INTO robots SELECT 'x${i}' AS id, ${Object.keys(row(one.id)).filter(k => k !== 'id').map(k => (k === 'elo' ? '3000' : k)).join()} FROM robots WHERE id = ?`).run(one.id);
    expect((await v.json('GET', '/api/board')).body.map((r: any) => r.id)).not.toContain(me.id);
    const { status, body } = await v.json('GET', `/api/profile/${me.id}`), sum = (k: string) => body.rivals.reduce((n: number, r: any) => n + r[k], 0);
    expect(status).toBe(200);
    expect(body.robot).toMatchObject({ id: me.id, owner: 'me', source: 'r1', rank: null });
    expect(body.of).toBe(HOUSE.filter(h => row(h.id)?.ready).length + 101); expect(body.place).toBeGreaterThan(100);
    expect([sum('won'), sum('drawn'), sum('lost')]).toEqual([body.robot.wins, body.robot.draws, body.robot.losses]);
    expect(body.rivals[0].name).toBeTruthy();
    expect((await (await guest('Bo')).json('GET', `/api/profile/${me.id}`)).body.robot).toMatchObject({ owner: 'other', source: null });
    await v.json('DELETE', `/api/robots/${me.id}`);
    expect((await v.json('GET', `/api/profile/${me.id}`)).status).toBe(404);
  });
  test('stay out of everyone\'s recent fights and the player\'s daily limit, but show up for the robot', async () => {
    const v = await guest(), { id } = (await fight(v)).body.match, [me] = await mine(v);
    for (let i = 0; i < 30; i++) await ranked.rate();
    expect((await v.json('GET', '/api/fights')).body.map((f: any) => f.id)).toEqual([id]);
    expect((await v.json('GET', `/api/fights?robot=${me.id}`)).body.length).toBeGreaterThan(1);
    expect(db.query('SELECT count(*) AS n FROM fights WHERE player_id IS NOT NULL').get()).toEqual({ n: 1 });
  });
  test('show an upset to everyone once the ratings are sure enough, but not a surprise about a new robot', async () => {
    db.query('UPDATE robots SET ready = 0 WHERE id NOT IN (?, ?)').run(trained[0].id, trained[1].id);
    const shown = async (spread: number) => {
      db.run('DELETE FROM fights');
      db.run('UPDATE robots SET elo = 1000, prior = 1000, spread = 35 WHERE id = ?', [trained[0].id]); db.run('UPDATE robots SET elo = 1300, prior = 1300, spread = ? WHERE id = ?', [spread, trained[1].id]);
      ranked['physics'] = { weigh: async () => 3, fight: async ([a]) => ({ ...result, winner: JSON.stringify(a.design) === JSON.stringify(trained[0].design) ? 0 : 1 }) };
      expect(await ranked.rate()).toBe(true);
      return ranked.recent().length;
    };
    expect(await shown(60)).toBe(1); expect(await shown(300)).toBe(0);
  });
  test('drop the result of a robot that was trained again or left meanwhile', async () => {
    const v = await guest(); await fight(v);
    const { id } = (await mine(v))[0];
    db.run("UPDATE robots SET ready = 0 WHERE player_id IS NULL AND id != ?", [one.id]);
    for (const change of [() => fight(v, 'r1', retrained(.02)), () => v.json('DELETE', `/api/robots/${id}`)]) {
      ranked['physics'] = { weigh: async () => 3, fight: async (_f, _s, background) => { if (background) await change(); return result; } };
      expect(await ranked.rate()).toBe(true);
    }
    expect(db.query('SELECT count(*) AS n FROM fights WHERE quiet = 1').get()).toEqual({ n: 0 });
  });
  test('give up on a robot that glitches or crashes', async () => {
    // Three are enough to show it.
    db.query('UPDATE robots SET ready = 0 WHERE id NOT IN (?, ?, ?)').run(...trained.slice(0, 3).map(h => h.id) as [string, string, string]);
    result = { winner: null, reason: 'glitch', time: 1 };
    expect(await settle()).toBeLessThanOrEqual(RATING.most * 3);
    // Without a single fight that counts, nothing is known about them.
    for (const r of (await new Visitor().json('GET', '/api/board')).body) expect(r).toMatchObject({ matches: 0, settled: false, rank: null });
    db.run('DELETE FROM fights');
    ranked['physics'] = { weigh: async () => 3, fight: async () => { throw new Error('crash'); } };
    let crashes = 0;
    while (await ranked.rate().catch(() => ++crashes)) if (crashes > 200) throw new Error('never gives up');
    expect(crashes).toBeGreaterThan(0);
  }, 30_000);
  test('keep to the glitch limit of a version when its opponents leave, and start again with a new one', async () => {
    const v = await guest(), [foe, next] = trained, glitches = () => (db.query("SELECT count(*) AS n FROM fights WHERE reason = 'glitch'").get() as { n: number }).n;
    await fight(v);
    const { id } = (await mine(v))[0];
    db.run('UPDATE robots SET ready = 0 WHERE player_id IS NULL AND id != ?', [foe.id]);
    result = { winner: null, reason: 'glitch', time: 1 };
    await settle();
    // Not all from one opponent, whose fault it may be.
    expect(glitches()).toBe(RATING.pairGlitches);
    db.run('UPDATE robots SET ready = id = ? WHERE player_id IS NULL', [next.id]);
    await settle();
    expect(glitches()).toBe(RATING.glitches);
    db.run('UPDATE robots SET ready = id = ? WHERE player_id IS NULL', [trained[2].id]);
    expect(await ranked.rate()).toBe(false);
    expect(glitches()).toBe(RATING.glitches);
    result = { winner: 0, reason: 'ring-out', time: 5 };
    await fight(v, 'r1', retrained(.03));
    expect(await ranked.rate()).toBe(true);
    expect(row(id).matches).toBe(2);
  });
  test('wait a day once a player has had many new versions', async () => {
    const v = await guest(); await fight(v);
    const { id } = (await mine(v))[0], { version_id } = row(id);
    // One opponent, which needs nothing itself.
    db.run('UPDATE robots SET ready = 0 WHERE player_id IS NULL AND id != ?', [one.id]); db.run('UPDATE robots SET spread = 20 WHERE id = ?', [one.id]);
    for (let i = 0; i < RATING.versionsPerDay; i++) db.query("INSERT INTO versions SELECT ?, robot_id, design, brain, game, created_at - 1000 FROM versions WHERE id = ?").run(`old${i}`, version_id);
    expect(await ranked.rate()).toBe(false);
    // Nor does it get them as somebody's opponent.
    db.run('UPDATE robots SET spread = 300 WHERE id = ?', [one.id]);
    expect(await ranked.rate()).toBe(false);
    expect(row(id).matches).toBe(1);
    db.run('UPDATE versions SET created_at = created_at - 90000000');
    expect(await ranked.rate()).toBe(true);
  });
  test('the league waits when there is nothing to do, wakes up for news, and stops', async () => {
    let calls = 0, left = 2;
    const fake = { rate: async () => { calls++; return left-- > 0; }, onChange: () => {} }, league = new League(fake, 60_000), run = league.run();
    await Bun.sleep(50); expect(calls).toBe(3);
    left = 1; fake.onChange(); await Bun.sleep(50); expect(calls).toBe(5);
    league.stop(); await run;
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
  test('background jobs let everyone else go first', async () => {
    const p = new Physics(), done: string[] = [], pair = [file(), file()] as any;
    await Promise.all([p.weigh(one.design).then(() => done.push('first')), p.fight(pair, 1, true).then(() => done.push('background')), p.weigh(one.design).then(() => done.push('second'))]);
    expect(done).toEqual(['first', 'second', 'background']);
    p.stop();
  });
  test('a hung job is stopped and the next one still runs', async () => {
    const p = new Physics(50, 1);
    await expect(p.weigh(one.design)).rejects.toThrow('too long');
    p['timeout'] = 15_000;
    expect(await p.weigh(one.design)).toBeGreaterThan(1);
    p.stop();
  });
});

test('a database from before agents is brought up to date', () => {
  const dir = resolve('node_modules/.db-test'), path = `${dir}/x.db`;
  rmSync(dir, { recursive: true, force: true });
  try {
    // As that release left it: the same tables, without the later steps.
    const old = openDb(path);
    for (const t of ['apps', 'garage', 'trainings']) old.run(`DROP TABLE ${t}`);
    for (const i of ['fights_shown', 'fights_a_version', 'fights_b_version', 'versions_robot_at']) old.run(`DROP INDEX ${i}`);
    for (const c of ['margin', 'prior', 'spread', 'settled']) old.run(`ALTER TABLE robots DROP COLUMN ${c}`);
    old.run('CREATE INDEX versions_robot ON versions(robot_id)'); old.run('ALTER TABLE fights DROP COLUMN quiet');
    old.run('DROP INDEX fights_glitch'); old.run('ALTER TABLE sessions DROP COLUMN agent'); old.run('PRAGMA user_version = 3');
    // Won once with the version before and lost once with this one.
    for (const r of ['r', 'foe']) old.run('INSERT INTO robots (id, name, version_id, elo, wins, losses, matches, created_at, updated_at) VALUES (?1, ?1, ?1, 1000, 1, 1, 2, 0, 0)', [r]);
    for (const [id, version, winner] of [['f1', 'gone', 0], ['f2', 'r', 1]] as const) old.run("INSERT INTO fights VALUES (?, 0, 'g', 1, NULL, 'r', ?, 'R', 1, 1, 'foe', 'foe', 'F', 1, 1, ?, 'ring-out', 1)", [id, version, winner]);
    old.run("INSERT INTO players VALUES ('p', 'P', 0)"); old.run("INSERT INTO sessions VALUES ('h', 'p', 9)"); old.close();
    const now = openDb(path);
    expect(now.query('SELECT * FROM sessions').all()).toEqual([{ hash: 'h', player_id: 'p', expires_at: 9, agent: 0 }]);
    expect(now.query('SELECT id, wins, losses, draws, matches, margin FROM robots ORDER BY id').all()).toEqual([{ id: 'foe', wins: 1, losses: 1, draws: 0, matches: 2, margin: 300 }, { id: 'r', wins: 0, losses: 1, draws: 0, matches: 1, margin: 300 }]);
    now.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('files outside the built page are not served', async () => {
  for (const p of ['/../package.json', '/%2e%2e/package.json', '/..%2fpackage.json', '/', '/assets/']) expect((await app(new Request(ORIGIN + p))).status).toBe(404);
});
