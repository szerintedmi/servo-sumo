import { createHash, randomBytes } from 'node:crypto';

export type ProviderId = 'google' | 'github';
interface Provider { authorize: string; token: string; scope: string; /** The provider's lasting id for the person. */ subject: (t: Record<string, unknown>, get: typeof fetch) => Promise<unknown> }
export interface Keys { id: string; secret: string }

/** Asks for as little as each provider allows: neither gives us an email address. */
const PROVIDERS: Record<ProviderId, Provider> = {
  google: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', scope: 'openid',
    // Straight from Google over TLS, so its signature needs no check (OpenID Connect Core 3.1.3.7).
    subject: async t => JSON.parse(Buffer.from(String(t.id_token).split('.')[1], 'base64url').toString()).sub,
  },
  github: {
    authorize: 'https://github.com/login/oauth/authorize', token: 'https://github.com/login/oauth/access_token', scope: '',
    subject: async (t, get) => {
      const r = await get('https://api.github.com/user', { headers: { authorization: `Bearer ${t.access_token}`, accept: 'application/vnd.github+json', 'user-agent': 'servo-sumo' }, signal: AbortSignal.timeout(10_000) });
      if (!r.ok) throw new Error(`GitHub user lookup: ${r.status}`);
      return ((await r.json()) as { id?: unknown }).id;
    },
  },
};
export const isProvider = (s: string): s is ProviderId => Object.hasOwn(PROVIDERS, s);

const token = () => randomBytes(32).toString('base64url');
/** Where to send the browser, and what to remember until it comes back. */
export function begin(p: ProviderId, keys: Keys, redirect: string) {
  const state = token(), verifier = token(), url = new URL(PROVIDERS[p].authorize);
  const q = { client_id: keys.id, redirect_uri: redirect, response_type: 'code', scope: PROVIDERS[p].scope, state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' };
  for (const [k, v] of Object.entries(q)) if (v) url.searchParams.set(k, v);
  return { url: url.href, state, verifier };
}
/** Trades the code for the person's id. */
export async function finish(p: ProviderId, keys: Keys, redirect: string, code: string, verifier: string, get: typeof fetch = fetch): Promise<string> {
  const r = await get(PROVIDERS[p].token, {
    method: 'POST', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({ client_id: keys.id, client_secret: keys.secret, code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirect }),
  });
  const t = (await r.json()) as Record<string, unknown>;
  // GitHub reports failures with status 200.
  if (!r.ok || t.error) throw new Error(`${p} token exchange: ${r.status} ${String(t.error ?? '')}`);
  const s = await PROVIDERS[p].subject(t, get);
  if ((typeof s !== 'string' && typeof s !== 'number') || s === '') throw new Error(`${p} gave no user id`);
  return String(s);
}
