import type { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { cleanName } from '../src/store/transfer.ts';
import { Problem } from '../kit/commands.ts';
import { Agent } from './agent.ts';
import { Apps, OAuthError } from './apps.ts';
import { Garage } from './garage.ts';
import { AgentKit } from './kit.ts';
import { answer } from './mcp.ts';
import { begin, finish, isProvider, type Keys, type ProviderId } from './oauth.ts';
import { Busy, type Physics } from './physics.ts';
import { Players, SESSION_DAYS } from './players.ts';
import { type Ranked, Refused } from './ranked.ts';

export interface AppOptions { db: Database; ranked: Ranked; physics: Pick<Physics, 'fight' | 'weigh'>; /** The site's address, such as https://sumo.example.com. */ origin: string; keys: Partial<Record<ProviderId, Keys>>; /** The built page. */ dist?: string; fetch?: typeof fetch }
const BODY_MAX = 250_000, GUESTS_PER_HOUR = 20;

const json = (v: unknown, status = 200, headers: HeadersInit = {}) => Response.json(v, { status, headers: { 'cache-control': 'no-store', ...headers } });
const text = (v: string, type: string) => new Response(v, { headers: { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-cache' } });
// MuJoCo's loader builds functions from strings, hence unsafe-eval. The page loads nothing from elsewhere.
const SECURITY = {
  'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self' blob: data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'strict-transport-security': 'max-age=31536000',
};

const bearer = (req: Request) => req.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];

export function createApp({ db, ranked, physics, origin, keys, dist = 'dist', fetch: get = fetch }: AppOptions) {
  const players = new Players(db), kit = new AgentKit(origin, ranked.game), apps = new Apps(db, origin), garage = new Garage(db, ranked.game), secure = origin.startsWith('https:');
  const services = { garage, ranked, physics, origin, guide: () => kit.guide(), kit: () => kit.address() };
  // __Host- keeps other subdomains from planting a cookie here. Browsers accept it over https only.
  const SID = secure ? '__Host-sid' : 'sid', TRIP = secure ? '__Host-trip' : 'trip';
  const cookie = (name: string, v: string, age: number) => `${name}=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure ? '; Secure' : ''}`;
  const cookies = (req: Request) => new Bun.CookieMap(req.headers.get('cookie') ?? '');
  const signedIn = (player: string) => cookie(SID, players.signIn(player), SESSION_DAYS * 86_400);

  const guests = new Map<string, number>();
  let guestsSince = Date.now();
  function guestLimit(req: Request) {
    if (Date.now() - guestsSince > 3_600_000) { guests.clear(); guestsSince = Date.now(); }
    // Set by Cloudflare; the port is only reachable through its tunnel. Not stored.
    const ip = req.headers.get('cf-connecting-ip') ?? 'local', n = (guests.get(ip) ?? 0) + 1;
    guests.set(ip, n);
    if (n > GUESTS_PER_HOUR) throw new Refused(429, 'Too many new players from your network. Try again in an hour.');
  }
  async function body(req: Request): Promise<Record<string, unknown>> {
    const text = await req.text();
    if (text.length > BODY_MAX) throw new Refused(413, 'That is too much data.');
    try { const v = JSON.parse(text); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } catch { /* below */ }
    throw new Refused(400, 'The request is not readable.');
  }
  function name(v: unknown): string {
    const n = typeof v === 'string' ? cleanName(v) : '';
    if (!n) throw new Refused(400, 'Choose a name first.');
    return n;
  }

  async function api(req: Request, path: string[]): Promise<Response> {
    const write = req.method !== 'GET' && req.method !== 'HEAD';
    if (path[0] === 'work') return work(req, path[1]);
    // Agents send a key instead of a cookie. No other site can make a browser do that, so they need no origin.
    const key = bearer(req), agent = key !== undefined;
    if (path.length === 1 && req.method === 'POST' && path[0] === 'agents') {
      const n = name((await body(req)).name);
      guestLimit(req);
      const p = players.create(n);
      return json({ player: p, key: players.signIn(p.id, true) }, 201);
    }
    // The kit comes for the key its player allowed in the browser. The code and the verifier are all the proof there is.
    if (path.length === 1 && req.method === 'POST' && path[0] === 'token') {
      const { code, verifier } = await body(req), r = typeof code === 'string' && typeof verifier === 'string' ? players.redeem(code, verifier) : null;
      if (!r) throw new Refused(400, 'This permission is no longer valid. Register again.');
      return json(r, 201);
    }
    // Sites on sibling subdomains count as "same site" for cookies, so check who is asking.
    if (write && !agent && req.headers.get('origin') !== origin) throw new Refused(403, 'This request came from another site. Agents need the header "Authorization: Bearer <key>".');
    const sid = agent ? undefined : cookies(req).get(SID) ?? undefined, me = players.who(agent ? key : sid, agent), route = `${req.method} ${path[0] ?? ''}`, [, id, act] = path;
    if (agent && !me) throw new Refused(401, 'This key is not valid. It may have been replaced by a newer one.');
    if (agent && write && ['me', 'key', 'connect', 'guest', 'logout', 'authorize', 'apps'].includes(path[0])) throw new Refused(403, 'An agent key can manage robots, not the account.');
    const need = () => { if (!me) throw new Refused(401, 'You are not signed in.'); return me.id; };
    // Tabs share the cookie, so a page can show one player while another is signed in. It says whom it means.
    // A key belongs to one player, so agents needn't.
    const other = () => new Refused(412, 'You are signed in as someone else now, perhaps from another tab. Nothing was changed.');
    const same = () => { const p = need(); if (!agent && req.headers.get('x-player') !== p) throw other(); return p; };
    const profile = (p: typeof me) => ({ player: p && { ...p, linked: players.linked(p.id) }, providers: Object.keys(keys), game: ranked.game });
    if (path.length === 1) switch (route) {
      case 'GET me': return json(profile(me));
      case 'PATCH me': { const p = same(), n = name((await body(req)).name); players.rename(p, n); return json(profile({ ...me!, name: n })); }
      case 'DELETE me': {
        // The page says which robots it has saved. Without that nobody promised to keep them.
        const { garage: safe } = (req.body ? await body(req) : {}) as { garage?: Record<string, unknown> }, p = same();
        if (safe !== undefined && (typeof safe !== 'object' || safe === null)) throw new Refused(400, 'The request is not readable.');
        if (safe && !garage.covered(p, safe)) throw new Refused(409, 'Your garage has just changed. Nothing was deleted. Try again.');
        players.forget(p);
        return json({}, 200, { 'set-cookie': cookie(SID, '', 0) });
      }
      case 'POST guest': {
        // The page took them for a newcomer. They should see whom they play as before anything happens in that name.
        if (me) throw other();
        const n = name((await body(req)).name);
        guestLimit(req);
        const p = players.create(n);
        return json(profile(p), 201, { 'set-cookie': signedIn(p.id) });
      }
      case 'POST key': return json({ key: players.signIn(same(), true) }, 201);
      case 'POST connect': {
        const p = same(), { challenge } = await body(req);
        if (typeof challenge !== 'string' || !/^[\w-]{43}$/.test(challenge)) throw new Refused(400, 'The request is not readable.');
        return json({ code: players.allow(p, challenge) }, 201);
      }
      // The site's own page asks the player whether an app may connect. It passes on what the app sent.
      case 'GET authorize': return json(apps.ask(new URL(req.url).search));
      case 'POST authorize': {
        const { query, allow } = await body(req);
        if (typeof query !== 'string') throw new Refused(400, 'The request is not readable.');
        return json({ to: apps.answer(query, allow === true ? same() : null) }, 201);
      }
      case 'GET apps': return json(agent ? [] : apps.list(need()));
      case 'POST logout': if (sid) players.signOut(sid); return json({}, 200, { 'set-cookie': cookie(SID, '', 0) });
      case 'GET board': return json(new URL(req.url).searchParams.get('toughest') === '1' ? ranked.ranking(me?.id ?? null) : ranked.board(me?.id ?? null));
      case 'GET matchups': return json(ranked.matchups());
      case 'GET robots': return json(me ? ranked.mine(me.id) : []);
      // The page takes this as the truth about who is playing, too: its copy of the garage belongs to that player.
      // `left`: players whose deletion it asked for, without getting an answer. Only their own browser knows the ids.
      case 'GET garage': {
        const gone = (new URL(req.url).searchParams.get('left') ?? '').split(',').filter(x => x).slice(0, 50).filter(x => !players.exists(x));
        return json(me ? { gone, player: { id: me.id, guest: !players.linked(me.id).length }, robots: garage.list(me.id), training: garage.now(me.id) } : { gone, player: null, robots: [], training: null });
      }
      case 'GET fights': return json(ranked.recent(new URL(req.url).searchParams.get('robot')));
    }
    if (path.length === 2) switch (route) {
      case 'GET robots': { const f = ranked.fighter(id); if (!f) throw new Refused(404, 'This robot is no longer on the leaderboard.'); return json(f); }
      case 'GET profile': { const r = ranked.profile(id, me?.id ?? null); if (!r) throw new Refused(404, 'This robot is not on the leaderboard. It may have been taken off.'); return json(r); }
      case 'GET garage': return json(garage.copy(need(), id));
      case 'PUT garage': {
        const { robot, base } = await body(req), p = same();
        if (!id || id.length > 64) throw new Refused(400, 'The request is not readable.');
        return json(garage.save(p, id, base, JSON.stringify(robot)));
      }
      case 'DELETE garage': { const { base } = await body(req); garage.discard(same(), id, base); return json({}); }
      case 'DELETE apps': apps.remove(same(), id); return json({});
      case 'DELETE robots': ranked.retire(need(), id); return json({});
      case 'GET fights': { const r = ranked.replay(id); if (!r) throw new Refused(404, 'There is no such fight.'); return json(r); }
    }
    if (path.length === 3 && route === 'POST garage' && act === 'stop') {
      const p = same();
      const q = new URL(req.url).searchParams, t = garage.now(p);
      // Names the training the player saw. That may have finished just now, which is as good, but another one on the same robot must go on.
      if (!q.get('training')) throw new Refused(400, 'This page is out of date. Reload it to stop the training.');
      if (t?.robot === id && t.id === q.get('training')) garage.stop(p, q.has('now'));
      return json({});
    }
    // Here `id` is the robot's id in the player's garage, and the robot comes along as it is there now.
    if (path.length === 3 && route === 'POST robots' && act === 'fight') {
      const p = same();
      if (!me!.name) throw new Refused(409, 'Choose a player name first.');
      if (!id || id.length > 64) throw new Refused(400, 'The request is not readable.');
      return json(await ranked.fight(p, id, JSON.stringify((await body(req)).robot)), 201);
    }
    throw new Refused(404, 'There is nothing here.');
  }

  /** For the player's computer, which trains what their agent asked for. Its code opens nothing else. */
  async function work(req: Request, id?: string): Promise<Response> {
    // Asked again after every wait, reading the request included: the code may have been withdrawn meanwhile.
    const token = bearer(req), who = () => { const p = token && garage.worker(token); if (!p) throw new Refused(401, 'This training link has expired. Ask your agent for a new one.'); return p; };
    if (req.method !== 'POST') throw new Refused(404, 'There is nothing here.');
    who();
    const v = await body(req), { runner } = v;
    if (typeof runner !== 'string' || !runner || runner.length > 64) throw new Refused(400, 'The request is not readable.');
    if (id) return json(garage.report(who(), id, v));
    // Held until there is something to do, for at most as long as proxies like.
    for (let i = 0; ; i++) {
      // Whoever hung up must not get the job, or nobody would do it.
      if (req.signal.aborted) return new Response(null, { status: 499 });
      const c = garage.claim(who(), runner, v.game, v.finishes === true);
      if (c.job || v.wait !== true || i >= 25) return json(c);
      await new Promise(ok => setTimeout(ok, 1000));
    }
  }

  /** /mcp, for agents that connect with nothing but this address. */
  async function mcp(req: Request): Promise<Response> {
    // Browsers name the page that asks. No other site has business here.
    const from = req.headers.get('origin'), key = bearer(req), app = key ? apps.who(key) : null, me = app ?? (key ? players.who(key, true) : null);
    if (from && from !== origin) throw new Refused(403, 'This request came from another site.');
    if (!me) return json({ error: 'Connect to Servo Sumo first.' }, 401, { 'www-authenticate': `Bearer ${key ? 'error="invalid_token", ' : ''}resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"` });
    if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405, { allow: 'POST' });
    const text = await req.text();
    if (text.length > BODY_MAX) throw new Refused(413, 'That is too much data.');
    // Some tools take a while, and the player can disconnect the agent meanwhile.
    const connected = () => (app ? apps.connected(app.id, app.app) : players.who(key, true)?.id === me.id);
    return answer(new Agent(services, me, connected), req.headers, text);
  }
  async function oauth(req: Request, step: string): Promise<Response> {
    // Asked in the browser. The page shows who is asking, and the player decides.
    if (req.method === 'GET' && step === 'authorize') return new Response(null, { status: 302, headers: { location: `${origin}/#/connect/app/${encodeURIComponent(new URL(req.url).search.slice(1))}`, 'cache-control': 'no-store' } });
    if (req.method !== 'POST' || !['register', 'token'].includes(step)) throw new Refused(404, 'There is nothing here.');
    try {
      if (step === 'register') return json(apps.register(await body(req)), 201);
      const text = await req.text();
      return json(apps.token(new URLSearchParams(text.length > 10_000 ? '' : text)), 200, { pragma: 'no-cache' });
    } catch (e) { if (e instanceof OAuthError) return json({ error: e.code, error_description: e.message }, 400); throw e; }
  }

  /** /auth/google sends the browser away; /auth/google/callback is where it returns. */
  async function auth(req: Request, [provider = '', step]: string[]): Promise<Response> {
    const k = isProvider(provider) ? keys[provider] : undefined;
    if (req.method !== 'GET' || !isProvider(provider) || !k) throw new Refused(404, 'There is nothing here.');
    const redirect = `${origin}/auth/${provider}/callback`, home = (how: string, ...set: string[]) => {
      const h = new Headers({ location: `/#/account/${how}`, 'cache-control': 'no-store' });
      for (const c of [cookie(TRIP, '', 0), ...set]) h.append('set-cookie', c);
      return new Response(null, { status: 302, headers: h });
    };
    if (step === undefined) {
      const { url, state, verifier } = begin(provider, k, redirect);
      return new Response(null, { status: 302, headers: { location: url, 'cache-control': 'no-store', 'set-cookie': cookie(TRIP, `${provider}.${state}.${verifier}`, 600) } });
    }
    if (step !== 'callback') throw new Refused(404, 'There is nothing here.');
    const q = new URL(req.url).searchParams, jar = cookies(req), [who, state, verifier] = (jar.get(TRIP) ?? '').split('.'), code = q.get('code');
    if (!code || !verifier || who !== provider || state !== q.get('state')) return home(q.get('error') === 'access_denied' ? 'cancelled' : 'failed');
    try {
      const subject = await finish(provider, k, redirect, code, verifier, get), old = jar.get(SID) ?? undefined, id = players.arrive(provider, subject, players.who(old));
      if (old) players.signOut(old);
      return home(players.name(id) ? 'done' : 'new', signedIn(id));
    } catch (e) { console.error('sign-in failed', e); return home('failed'); }
  }

  async function page(path: string): Promise<Response> {
    const rel = normalize(path === '/' ? '/index.html' : path), file = join(dist, rel);
    if (rel.includes('..') || rel.includes('\0') || rel.endsWith('/') || !existsSync(file)) return new Response('Not found', { status: 404 });
    // Vite puts a hash in these names, so they never change.
    return new Response(Bun.file(file), { headers: { 'cache-control': rel.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' } });
  }

  async function handle(req: Request): Promise<Response> {
    let path = new URL(req.url).pathname;
    try {
      try { path = decodeURIComponent(path); } catch { throw new Refused(400, 'The address is not readable.'); }
      const [, top, ...rest] = path.split('/');
      if (path === '/healthz') { db.query('SELECT 1').get(); return json({ ok: true, game: ranked.game }); }
      if (top === 'api') return await api(req, rest);
      if (path === '/agents.md' || path === '/llms.txt') return text(await kit.guide(), 'text/markdown');
      if (top === 'kit' && rest.length === 1) {
        if (/^servo-sumo(-\w+)?\.tgz$/.test(rest[0])) return new Response(await kit.tarball(), { headers: { 'content-type': 'application/gzip', 'cache-control': 'no-cache' } });
        const example = kit.example(rest[0]);
        if (example) return text(example, 'text/plain');
      }
      // The kit knows this server, which may not be where the page is: `bun run dev` has its own.
      if (top === 'connect' && /^[\w-]+(\/[\w-]+){0,2}$/.test(rest.join('/'))) return new Response(null, { status: 302, headers: { location: `${origin}/#/connect/${rest.join('/')}`, 'cache-control': 'no-store' } });
      if (path === '/mcp') return await mcp(req);
      if (top === 'oauth' && rest.length === 1) return await oauth(req, rest[0]);
      if (top === '.well-known') { const about = apps.about(path); if (about) return json(about); }
      if (top === 'auth') return await auth(req, rest);
      return await page(path);
    } catch (e) {
      if (e instanceof Refused) return json({ error: e.message }, e.status);
      if (e instanceof Problem) return json({ error: e.message }, 400);
      if (e instanceof Busy) return json({ error: e.message }, 503, { 'retry-after': '5' });
      console.error(req.method, path, e);
      return json({ error: 'Something went wrong on the server.' }, 500);
    }
  }
  return async (req: Request) => {
    const r = await handle(req);
    for (const [k, v] of Object.entries(SECURITY)) if (secure || k !== 'strict-transport-security') r.headers.set(k, v);
    return r;
  };
}
