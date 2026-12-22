import type { Database } from 'bun:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { revokeTraining } from './garage.ts';
import type { Player } from './players.ts';
import { Refused } from './ranked.ts';

const DAY = 86_400_000, ACCESS_MS = 3_600_000, IDLE_MS = 180 * DAY, CODE_MS = 60_000;
const secret = () => randomBytes(32).toString('base64url'), hash = (t: string) => createHash('sha256').update(t).digest('hex');
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

/** An error that OAuth has a word for (RFC 6749, 7591). */
export class OAuthError extends Error { constructor(public code: string, message: string) { super(message); } }
interface Client { name: string; redirects: string[] }
interface Ask { client: Client; redirect: string; challenge: string; state: string | null }
interface Grant { id: string; player_id: string; refresh: string; previous: string | null; refreshed_at: number; client: string }

/** https, or a port on the player's own computer. Nothing else, because the page sends the browser there. */
function redirectUrl(v: unknown): URL | null {
  if (typeof v !== 'string' || v.length > 500 || !URL.canParse(v)) return null;
  const u = new URL(v);
  return !u.hash && !u.username && !u.password && (u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.includes(u.hostname))) ? u : null;
}
/** Programs on the player's computer take whatever port is free (RFC 8252). */
function same(asked: string, registered: string): boolean {
  if (asked === registered) return true;
  const a = redirectUrl(asked), b = redirectUrl(registered);
  if (!a || !b || a.protocol !== 'http:') return false;
  a.port = b.port = '';
  return a.href === b.href;
}

/**
 * Lets Claude, Codex and other apps act for a player at /mcp. This is the OAuth server that the MCP specification asks
 * for: an app registers itself, the player allows it on this site, and the app trades the code for its tokens.
 */
export class Apps {
  /** Lost in a restart, which costs one more click. */
  private codes = new Map<string, { player: string; client: string; name: string; redirect: string; challenge: string; until: number }>();
  readonly resource: string;
  constructor(private db: Database, private origin: string) { this.resource = `${origin}/mcp`; }

  about(path: string): object | null {
    if (path === '/.well-known/oauth-protected-resource' || path === '/.well-known/oauth-protected-resource/mcp') return { resource: this.resource, authorization_servers: [this.origin], bearer_methods_supported: ['header'], resource_name: 'Servo Sumo' };
    if (path === '/.well-known/oauth-authorization-server') return {
      issuer: this.origin, authorization_endpoint: `${this.origin}/oauth/authorize`, token_endpoint: `${this.origin}/oauth/token`, registration_endpoint: `${this.origin}/oauth/register`,
      response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], authorization_response_iss_parameter_supported: true,
    };
    return null;
  }

  /** Anyone may register, so there is nothing to keep: the id itself says what was registered. */
  register(v: Record<string, unknown>) {
    const uris = v.redirect_uris, name = typeof v.client_name === 'string' ? v.client_name.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 60) : '';
    if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every(redirectUrl)) throw new OAuthError('invalid_redirect_uri', 'redirect_uris must be https addresses, or http on localhost.');
    const client_id = Buffer.from(JSON.stringify([name || 'An app', uris])).toString('base64url');
    if (client_id.length > 3000) throw new OAuthError('invalid_client_metadata', 'That is too much data.');
    return { client_id, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: name || 'An app', redirect_uris: uris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' };
  }
  private client(id: string): Client | null {
    if (id.length > 3000) return null;
    try {
      const [name, redirects] = JSON.parse(Buffer.from(id, 'base64url').toString());
      return typeof name === 'string' && name.length <= 60 && Array.isArray(redirects) && redirects.every(redirectUrl) ? { name, redirects } : null;
    } catch { return null; }
  }

  /** Reads a request for permission. Whatever is wrong is shown on this site: the address to return to can't be trusted yet. */
  private read(query: string): Ask {
    const q = new URLSearchParams(query), client = this.client(q.get('client_id') ?? ''), redirect = q.get('redirect_uri') ?? '', challenge = q.get('code_challenge') ?? '', resource = q.get('resource');
    if (!client) throw new Refused(400, 'This app is not registered here. Remove it from your agent and add it again.');
    if (!redirectUrl(redirect) || !client.redirects.some(r => same(redirect, r))) throw new Refused(400, 'The app wants to send you to an address it did not register.');
    if (q.get('response_type') !== 'code' || q.get('code_challenge_method') !== 'S256' || !/^[\w-]{43}$/.test(challenge)) throw new Refused(400, 'The app asked in a way this site does not support.');
    if (resource !== null && !this.here(resource)) throw new Refused(400, 'The app asked for access to another site.');
    return { client, redirect, challenge, state: q.get('state') };
  }
  private here(resource: string) { return [this.resource, `${this.resource}/`, this.origin, `${this.origin}/`].includes(resource); }
  /** What the player gets to see before they decide. Anyone can call their app Claude, so the address matters more than the name. */
  ask(query: string) { const { client, redirect } = this.read(query), u = new URL(redirect); return { name: client.name, host: u.host, local: u.protocol === 'http:' }; }
  /** Where the browser goes with the player's answer. */
  answer(query: string, player: string | null): string {
    const { client, redirect, challenge, state } = this.read(query), to = new URL(redirect);
    if (player) {
      for (const [k, c] of this.codes) if (c.until < Date.now()) this.codes.delete(k);
      const code = secret();
      this.codes.set(hash(code), { player, client: new URLSearchParams(query).get('client_id')!, name: client.name, redirect, challenge, until: Date.now() + CODE_MS });
      to.searchParams.set('code', code);
    } else to.searchParams.set('error', 'access_denied');
    if (state !== null) to.searchParams.set('state', state);
    to.searchParams.set('iss', this.origin);
    return to.href;
  }

  token(form: URLSearchParams) {
    const resource = form.get('resource'), id = form.get('client_id') ?? '';
    if (resource !== null && !this.here(resource)) throw new OAuthError('invalid_target', 'There is no such resource here.');
    switch (form.get('grant_type')) {
      case 'authorization_code': {
        const key = hash(form.get('code') ?? ''), c = this.codes.get(key), verifier = form.get('code_verifier') ?? '';
        this.codes.delete(key);
        if (!c || c.until < Date.now() || c.client !== id || c.redirect !== form.get('redirect_uri') || createHash('sha256').update(verifier).digest('base64url') !== c.challenge) throw new OAuthError('invalid_grant', 'This permission is no longer valid.');
        // Deleted meanwhile, or merged into another account.
        if (!this.db.query('SELECT 1 FROM players WHERE id = ?').get(c.player)) throw new OAuthError('invalid_grant', 'This account no longer exists.');
        const now = Date.now(), grant = randomUUID(), t = this.fresh();
        this.db.query('DELETE FROM apps WHERE refreshed_at < ?').run(now - IDLE_MS);
        this.db.query('INSERT INTO apps (id, player_id, client, name, host, access, access_until, refresh, created_at, refreshed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(grant, c.player, id, c.name, new URL(c.redirect).hostname, hash(t.access_token), now + ACCESS_MS, hash(t.refresh_token), now, now);
        return t;
      }
      case 'refresh_token': {
        const old = hash(form.get('refresh_token') ?? ''), now = Date.now(), g = this.db.query('SELECT * FROM apps WHERE (refresh = ?1 OR previous = ?1) AND client = ?2 AND refreshed_at > ?3').get(old, id, now - IDLE_MS) as Grant | null;
        // One that was already traded in may have been stolen, so nobody keeps access. Right after, it is two windows of one app.
        if (g && g.refresh !== old && now - g.refreshed_at > 60_000) this.remove(g.player_id, g.id);
        if (!g || g.refresh !== old) throw new OAuthError('invalid_grant', 'This permission is no longer valid. Connect again.');
        const t = this.fresh();
        this.db.query('UPDATE apps SET access = ?, access_until = ?, refresh = ?, previous = ?, refreshed_at = ? WHERE id = ?').run(hash(t.access_token), now + ACCESS_MS, hash(t.refresh_token), old, now, g.id);
        return t;
      }
    }
    throw new OAuthError('unsupported_grant_type', 'Use authorization_code or refresh_token.');
  }
  private fresh() { return { access_token: secret(), token_type: 'Bearer', expires_in: ACCESS_MS / 1000, refresh_token: secret() }; }

  /** `app`: the connection that the token belongs to. It stays the same when the token is renewed. */
  who(token: string): (Player & { app: string }) | null {
    return this.db.query('SELECT p.id, p.name, a.id AS app FROM apps a JOIN players p ON p.id = a.player_id WHERE a.access = ? AND a.access_until > ?').get(hash(token), Date.now()) as (Player & { app: string }) | null;
  }
  connected(player: string, app: string): boolean { return !!this.db.query('SELECT 1 FROM apps WHERE id = ? AND player_id = ?').get(app, player); }
  list(player: string) { return this.db.query('SELECT id, name, host, created_at AS since FROM apps WHERE player_id = ? AND refreshed_at > ? ORDER BY created_at').all(player, Date.now() - IDLE_MS) as { id: string; name: string; host: string; since: number }[]; }
  /** The app may still know the code for training, so that goes too. */
  remove(player: string, id: string) {
    this.db.transaction(() => {
      if (!this.db.query('DELETE FROM apps WHERE id = ? AND player_id = ?').run(id, player).changes) throw new Refused(404, 'That app is not connected any more.');
      revokeTraining(this.db, player);
    })();
  }
}
