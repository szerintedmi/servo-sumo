import type { Design } from '../core/design.ts';
import type { MatchRecord, ReplayData } from '../store/types.ts';
import type { exportRobot } from '../store/transfer.ts';

/** What the server (server/app.ts) answers. */
export type ProviderId = 'google' | 'github';
export interface Me { player: { id: string; name: string; linked: ProviderId[] } | null; providers: ProviderId[]; game: string }
export interface OnlineRobot { id: string; name: string; elo: number; wins: number; losses: number; draws: number; matches: number; /** false: the game has changed and it needs an update. */ ready: boolean; owner: 'me' | 'house' | 'other'; player: string | null; design: Design }
export interface OnlineFight { match: MatchRecord; data: ReplayData | null }

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let r: Response;
  try { r = await fetch(`/api/${path}`, { method, ...(body !== undefined && { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) }); }
  catch { throw new Error('The server cannot be reached. Check your connection.'); }
  // Something else answers when the page runs without its server.
  if (!r.headers.get('content-type')?.includes('json')) throw new Error('The online ranking is not available here.');
  const v = await r.json();
  if (!r.ok) throw new Error((v as { error?: string }).error ?? `The server answered ${r.status}.`);
  return v as T;
}
const file = (r: Parameters<typeof exportRobot>[0], pack: typeof exportRobot) => ({ robot: JSON.parse(pack(r)) });

export const online = {
  me: () => call<Me>('GET', 'me'),
  join: (name: string) => call<Me>('POST', 'guest', { name }),
  rename: (name: string) => call<Me>('PATCH', 'me', { name }),
  signOut: () => call('POST', 'logout'),
  forget: () => call('DELETE', 'me'),
  board: () => call<OnlineRobot[]>('GET', 'board'),
  mine: () => call<OnlineRobot[]>('GET', 'robots'),
  fights: () => call<MatchRecord[]>('GET', 'fights'),
  fight: (id: string) => call<OnlineFight>('GET', `fights/${encodeURIComponent(id)}`),
  enter: (r: Parameters<typeof exportRobot>[0], pack: typeof exportRobot) => call<OnlineRobot>('POST', 'robots', file(r, pack)),
  update: (id: string, r: Parameters<typeof exportRobot>[0], pack: typeof exportRobot) => call<OnlineRobot>('PUT', `robots/${id}`, file(r, pack)),
  retire: (id: string) => call('DELETE', `robots/${id}`),
  challenge: (id: string) => call<OnlineFight>('POST', `robots/${id}/fight`),
};
