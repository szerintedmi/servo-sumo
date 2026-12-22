import type { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { cleanName } from '../src/store/transfer.ts';
import { begin, finish, isProvider, type Keys, type ProviderId } from './oauth.ts';
import { Busy } from './physics.ts';
import { Players, SESSION_DAYS } from './players.ts';
import { type Ranked, Refused } from './ranked.ts';

export interface AppOptions { db: Database; ranked: Ranked; /** The site's address, such as https://sumo.example.com. */ origin: string; keys: Partial<Record<ProviderId, Keys>>; /** The built page. */ dist?: string; fetch?: typeof fetch }
const BODY_MAX = 200_000, GUESTS_PER_HOUR = 20;

const json = (v: unknown, status = 200, headers: HeadersInit = {}) => Response.json(v, { status, headers: { 'cache-control': 'no-store', ...headers } });
// MuJoCo's loader builds functions from strings, hence unsafe-eval. The page loads nothing from elsewhere.
const SECURITY = {
  'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self' blob: data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'strict-transport-security': 'max-age=31536000',
};

export function createApp({ db, ranked, origin, keys, dist = 'dist', fetch: get = fetch }: AppOptions) {
  const players = new Players(db), secure = origin.startsWith('https:');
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
    // Sites on sibling subdomains count as "same site" for cookies, so check who is asking.
    if (write && req.headers.get('origin') !== origin) throw new Refused(403, 'This request came from another site.');
    const sid = cookies(req).get(SID) ?? undefined, me = players.who(sid), route = `${req.method} ${path[0] ?? ''}`, [, id, act] = path;
    const need = () => { if (!me) throw new Refused(401, 'You are not signed in.'); return me.id; };
    // Tabs share the cookie, so a page can show one player while another is signed in. It says whom it means.
    const other = () => new Refused(412, 'You are signed in as someone else now, perhaps from another tab. Nothing was changed.');
    const same = () => { const p = need(); if (req.headers.get('x-player') !== p) throw other(); return p; };
    const profile = (p: typeof me) => ({ player: p && { ...p, linked: players.linked(p.id) }, providers: Object.keys(keys), game: ranked.game });
    if (path.length === 1) switch (route) {
      case 'GET me': return json(profile(me));
      case 'PATCH me': { const p = same(), n = name((await body(req)).name); players.rename(p, n); return json(profile({ ...me!, name: n })); }
      case 'DELETE me': players.forget(same()); return json({}, 200, { 'set-cookie': cookie(SID, '', 0) });
      case 'POST guest': {
        // The page took them for a newcomer. They should see whom they play as before anything happens in that name.
        if (me) throw other();
        const n = name((await body(req)).name);
        guestLimit(req);
        const p = players.create(n);
        return json(profile(p), 201, { 'set-cookie': signedIn(p.id) });
      }
      case 'POST logout': if (sid) players.signOut(sid); return json({}, 200, { 'set-cookie': cookie(SID, '', 0) });
      case 'GET board': return json(ranked.board(me?.id ?? null));
      case 'GET robots': return json(me ? ranked.mine(me.id) : []);
      case 'GET fights': return json(ranked.recent());
    }
    if (path.length === 2) switch (route) {
      case 'GET robots': { const f = ranked.fighter(id); if (!f) throw new Refused(404, 'This robot is no longer on the leaderboard.'); return json(f); }
      case 'DELETE robots': ranked.retire(need(), id); return json({});
      case 'GET fights': { const r = ranked.replay(id); if (!r) throw new Refused(404, 'There is no such fight.'); return json(r); }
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
      if (top === 'auth') return await auth(req, rest);
      return await page(path);
    } catch (e) {
      if (e instanceof Refused) return json({ error: e.message }, e.status);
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
