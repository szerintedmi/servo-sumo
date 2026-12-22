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
import { Physics } from '../../server/physics.ts';
import { LIMITS, Ranked } from '../../server/ranked.ts';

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
  async send(method: string, path: string, data?: unknown, headers: Record<string, string> = {}) {
    const r = await app(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, cookie: [...this.jar].map(c => c.join('=')).join('; '), ...headers }, body: data === undefined ? undefined : JSON.stringify(data) }));
    for (const c of r.headers.getSetCookie()) { const [, k, v] = c.match(/^([^=]+)=([^;]*)/)!; if (v) this.jar.set(k, v); else this.jar.delete(k); }
    return r;
  }
  async json(method: string, path: string, data?: unknown) { const r = await this.send(method, path, data); return { status: r.status, body: await r.json() as any }; }
  async signIn(provider: string, code: string) {
    const to = new URL((await this.send('GET', `/auth/${provider}`)).headers.get('location')!);
    return (await this.send('GET', `/auth/${provider}/callback?code=${code}&state=${to.searchParams.get('state')}`)).headers.get('location');
  }
}
const guest = async (name = 'Ann') => { const v = new Visitor(); await v.json('POST', '/api/guest', { name }); return v; };
/** Lets the next fight start without waiting out the gap. */
const rest = () => db.run('UPDATE fights SET at = at - 60000');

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
    await a.json('POST', '/api/robots', { robot: file() });
    expect(await a.signIn('google', 'p1')).toBe('/#/account/done');
    expect((await a.json('GET', '/api/me')).body.player).toMatchObject({ name: 'Ann', linked: ['google'] });
    const b = await guest('Phone');
    await b.json('POST', '/api/robots', { robot: file('Second') });
    await b.signIn('google', 'p1');
    expect((await b.json('GET', '/api/robots')).body.map((r: any) => r.name)).toEqual(['Bot', 'Second']);
  });
  test('GitHub links to the same account, but never swallows a claimed one', async () => {
    const a = await guest();
    await a.signIn('google', 'p1'); await a.signIn('github', 'gh1');
    expect((await a.json('GET', '/api/me')).body.player.linked).toEqual(['github', 'google']);
    const b = await guest('Bob');
    await b.json('POST', '/api/robots', { robot: file('Bobs') });
    await b.signIn('google', 'p2'); await b.signIn('github', 'gh1');
    expect((await b.json('GET', '/api/me')).body.player.name).toBe('Ann');
    expect((await b.json('GET', '/api/robots')).body).toEqual([]);
    expect(db.query("SELECT count(*) AS n FROM players WHERE name = 'Bob'").get()).toEqual({ n: 1 });
  });
  test('a forged or failed sign-in changes nothing', async () => {
    const v = await guest();
    await v.send('GET', '/auth/google');
    expect((await v.send('GET', '/auth/google/callback?code=p9&state=wrong')).headers.get('location')).toBe('/#/account/failed');
    expect(await v.signIn('github', 'bad')).toBe('/#/account/failed');
    expect(await v.signIn('github', 'nobody')).toBe('/#/account/failed');
    expect(db.query('SELECT count(*) AS n FROM identities').get()).toEqual({ n: 0 });
  });
  test('deleting an account removes its robots but not the results', async () => {
    const v = await guest(), { body } = await v.json('POST', '/api/robots', { robot: file() });
    await v.json('POST', `/api/robots/${body.id}/fight`);
    await v.json('DELETE', '/api/me');
    expect((await v.json('GET', '/api/me')).body.player).toBeNull();
    expect(db.query('SELECT count(*) AS n FROM robots WHERE player_id IS NOT NULL').get()).toEqual({ n: 0 });
    expect((await v.json('GET', '/api/fights')).body).toHaveLength(1);
  });
});

describe('robots', () => {
  test('refuses what could not fight', async () => {
    const v = await guest(), put = (robot: unknown) => v.json('POST', '/api/robots', { robot });
    expect((await put({ ...file(), brain: null })).status).toBe(400);
    expect((await put({ ...file(), brain: { ...file().brain, theta: [1] } })).status).toBe(400);
    expect((await put('nonsense')).status).toBe(400);
    expect((await put({ ...file(), design: { root: { type: 'core', size: 'l', slots: Object.fromEntries(['fl', 'fr', 'bl', 'br', 'front', 'back', 'left', 'right', 'top'].map(s => [s, { type: 'spinner', size: 'l' }])) } }, brain: null })).status).toBe(400);
    expect((await new Visitor().json('POST', '/api/robots', { robot: file() })).status).toBe(401);
  });
  test('an update keeps the rating and the old version; only the owner can do it', async () => {
    const v = await guest(), { body } = await v.json('POST', '/api/robots', { robot: file() });
    await v.json('POST', `/api/robots/${body.id}/fight`);
    const up = await v.json('PUT', `/api/robots/${body.id}`, { robot: file('Better') });
    expect(up.body).toMatchObject({ id: body.id, name: 'Better', matches: 1, wins: 1 });
    expect(db.query('SELECT count(*) AS n FROM versions WHERE robot_id = ?').get(body.id)).toEqual({ n: 2 });
    const other = await guest('Eve');
    expect((await other.json('PUT', `/api/robots/${body.id}`, { robot: file() })).status).toBe(404);
    expect((await other.json('DELETE', `/api/robots/${body.id}`)).status).toBe(404);
    expect((await other.json('POST', `/api/robots/${body.id}/fight`)).status).toBe(404);
  });
  test('the number of robots is capped, also for requests at the same moment', async () => {
    const v = await guest(), all = await Promise.all(Array.from({ length: LIMITS.robots + 3 }, () => v.json('POST', '/api/robots', { robot: file() })));
    expect(all.filter(r => r.status === 201)).toHaveLength(LIMITS.robots);
  });
});

describe('ranked fights', () => {
  test('move both ratings together and never meet your own robot', async () => {
    const v = await guest(), { body } = await v.json('POST', '/api/robots', { robot: file() });
    await v.json('POST', '/api/robots', { robot: file('Twin') });
    for (let i = 0; i < 12; i++) {
      const f = (await v.json('POST', `/api/robots/${body.id}/fight`)).body, [a, b] = f.match.sides;
      expect(b.name).not.toBe('Twin');
      expect(a.eloAfter).toBeGreaterThan(a.eloBefore); expect(b.eloAfter).toBeLessThan(b.eloBefore);
      expect(f.data.fighters).toHaveLength(2);
      rest();
    }
    expect((await v.json('GET', '/api/board')).body.find((r: any) => r.id === body.id)).toMatchObject({ owner: 'me', wins: 12, matches: 12 });
  });
  test('a glitch changes no rating', async () => {
    result = { winner: null, reason: 'glitch', time: 1 };
    const v = await guest(), { body } = await v.json('POST', '/api/robots', { robot: file() });
    await v.json('POST', `/api/robots/${body.id}/fight`);
    expect((await v.json('GET', '/api/robots')).body[0]).toMatchObject({ elo: 1000, matches: 0 });
  });
  test('fights are paced and capped per day', async () => {
    const v = await guest(), { body } = await v.json('POST', '/api/robots', { robot: file() }), go = () => v.json('POST', `/api/robots/${body.id}/fight`);
    expect((await Promise.all([go(), go()])).map(r => r.status).sort()).toEqual([201, 429]);
    expect((await go()).status).toBe(429);
    rest(); expect((await go()).status).toBe(201);
    const [f] = db.query('SELECT * FROM fights').all() as any[];
    for (let i = 0; i < LIMITS.fightsPerDay; i++) db.query('INSERT INTO fights SELECT ?, at - 60000, game, seed, player_id, a_robot, a_version, a_name, a_before, a_after, b_robot, b_version, b_name, b_before, b_after, winner, reason, time FROM fights WHERE id = ?').run(`x${i}`, f.id);
    expect((await go()).body.error).toMatch(/in a day/);
  });
  test('after a physics change robots are checked again and old replays are retired', async () => {
    const v = await guest(), { body } = await v.json('POST', '/api/robots', { robot: file() });
    const fight = (await v.json('POST', `/api/robots/${body.id}/fight`)).body.match.id;
    let kg = 3;
    const next = new Ranked(db, { weigh: async () => kg, fight: async () => result }, 'game-2');
    await next.open(house);
    expect(next.replay(fight)).toMatchObject({ data: null, match: { replayable: false } });
    expect(next.board(null).some(r => (r as any).id === body.id)).toBe(true);
    kg = 9;
    await new Ranked(db, { weigh: async () => kg, fight: async () => result }, 'game-3').open(house);
    expect(next.board(null).some(r => (r as any).id === body.id)).toBe(false);
  });
});

describe('with real physics', () => {
  let f: any;
  beforeAll(() => { f = null; });
  test('a stored fight replays to the same end from its seed', async () => {
    ranked = new Ranked(db, real, gameVersion());
    await ranked.open(house);
    const p = db.query("INSERT INTO players VALUES ('p', 'P', 0) RETURNING id").get() as { id: string };
    const r = await ranked.enter(p.id, JSON.stringify(file())) as unknown as { id: string };
    f = await ranked.fight(p.id, r.id);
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
