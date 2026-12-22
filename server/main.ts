import { join } from 'node:path';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { gameVersion } from './game-version.ts';
import { League } from './league.ts';
import type { Keys, ProviderId } from './oauth.ts';
import { Physics } from './physics.ts';
import { Ranked } from './ranked.ts';

const env = process.env, port = Number(env.PORT || 8790), origin = (env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/$/, '');
const keys: Partial<Record<ProviderId, Keys>> = {};
for (const p of ['google', 'github'] as const) {
  const id = env[`${p.toUpperCase()}_CLIENT_ID`], secret = env[`${p.toUpperCase()}_CLIENT_SECRET`];
  // A provider without keys is simply not offered.
  if (id && secret) keys[p] = { id, secret };
}
const dist = env.DIST_DIR || 'dist', db = openDb(join(env.DATA_DIR || 'data', 'servo-sumo.db')), physics = new Physics(), ranked = new Ranked(db, physics, gameVersion());
const house = Bun.file('public/house-brains.json');
await ranked.open((await house.exists()) ? ((await house.json()).robots ?? {}) : {});
const server = Bun.serve({ port, hostname: env.BIND_HOST || '127.0.0.1', maxRequestBodySize: 256_000, idleTimeout: 60, fetch: createApp({ db, ranked, physics, origin, keys, dist }) });
const league = env.BACKGROUND_FIGHTS === 'off' ? null : new League(ranked);
void league?.run();
console.log(`Servo Sumo on ${server.url} for ${origin}, sign-in: ${Object.keys(keys).join(', ') || 'guests only'}, game ${ranked.game}`);

// Lets a running fight finish, so a deploy costs nobody a result.
for (const s of ['SIGTERM', 'SIGINT'] as const) process.once(s, async () => { league?.stop(); await server.stop(); physics.stop(); db.close(); process.exit(0); });
