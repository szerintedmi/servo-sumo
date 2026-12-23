import type { Design } from '../core/design.ts';
import type { Fighter } from '../core/match.ts';
import { exportRobot } from '../store/transfer.ts';
import type { Remote } from '../store/sync.ts';
import type { MatchRecord, ReplayData, RobotRecord } from '../store/types.ts';

/** What the server (server/app.ts) answers. */
export type ProviderId = 'google' | 'github';
export interface Me { player: { id: string; name: string; linked: ProviderId[] } | null; providers: ProviderId[]; game: string }
export interface OnlineRobot {
  id: string; name: string; elo: number; wins: number; losses: number; draws: number; matches: number;
  /** The typical error of `elo`. */
  margin: number;
  /** Enough fights for a reliable Elo. Until then the server runs more by itself. */
  settled: boolean;
  /** How far it is on its way to that, from 0 to 1. */
  progress: number;
  /** On the leaderboard now. */
  active: boolean;
  owner: 'me' | 'house' | 'other'; player: string | null; design: Design;
  /** For the player's own robots: which robot in the garage it is. */
  source: string | null;
}
/** `form`: its latest results, oldest first. `rank`: shared by robots too close to tell apart, null while settling. */
export type RankedRobot = OnlineRobot & { rank: number | null; form: ('win' | 'loss' | 'draw')[] };
/** How a robot did against one other. */
export interface Rival { id: string; name: string; won: number; drawn: number; lost: number }
/** One robot, however far down the leaderboard. `place`: by Elo alone, so it has one while its rank is still being calculated. */
export interface Profile { robot: RankedRobot; place: number; of: number; rivals: (OnlineRobot & Rival)[] }
/** Everyone's results against everyone they met, by robot. */
export type Matchups = Map<string, Map<string, Rival>>;
/** The rival that cost a robot the most points: a loss is one, a draw half. */
export function toughest(m: Matchups, id: string): Rival | null {
  const cost = (r: Rival) => r.lost + r.drawn / 2, share = (r: Rival) => cost(r) / (r.won + r.drawn + r.lost);
  return [...m.get(id)?.values() ?? []].filter(cost).sort((a, b) => cost(b) - cost(a) || share(b) - share(a))[0] ?? null;
}
export interface OnlineFight { match: MatchRecord; data: ReplayData | null }

/** `status`: what the server answered. */
class Refused extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }
/** `wait`: gives up after this many milliseconds. Reading always does. */
async function call<T>(method: string, path: string, body?: unknown, player?: string, wait = method === 'GET' ? 8000 : 0): Promise<T> {
  let r: Response;
  try { r = await fetch(`/api/${path}`, { method, ...(wait && { signal: AbortSignal.timeout(wait) }), ...(body !== undefined && { body: JSON.stringify(body) }),
    headers: { ...(body !== undefined && { 'content-type': 'application/json' }), ...(player && { 'x-player': player }) } }); }
  catch { throw new Error('The server cannot be reached. Check your connection.'); }
  // Something else answers when the page runs without its server.
  if (!r.headers.get('content-type')?.includes('json')) throw new Error('The leaderboard is not available here.');
  const v = await r.json();
  // Another tab signed out, or signed in as someone else.
  if (r.status === 401 || r.status === 412) dispatchEvent(new Event('account-stale'));
  if (!r.ok) throw new Refused(r.status, (v as { error?: string }).error ?? `The server answered ${r.status}.`);
  return v as T;
}
const robotPath = (id: string) => `garage/${encodeURIComponent(id)}`;
/** The garage must not keep the player waiting for long: this browser's copy will do. */
const garage: Remote = {
  list: left => call('GET', `garage${left.length ? `?left=${left.map(encodeURIComponent).join()}` : ''}`),
  get: id => call('GET', robotPath(id)),
  put: (id, robot, base, player) => call('PUT', robotPath(id), { robot: JSON.parse(robot), base }, player, 8000),
  remove: (id, base, player) => call('DELETE', robotPath(id), { base }, player, 8000),
  stop: (id, player) => call('POST', `${robotPath(id)}/stop`, undefined, player),
};
export const online = {
  garage,
  me: () => call<Me>('GET', 'me'),
  join: (name: string) => call<Me>('POST', 'guest', { name }),
  // `player` is whom the page shows. The server refuses if someone else is signed in by now.
  rename: (name: string, player: string) => call<Me>('PATCH', 'me', { name }, player),
  /** A new key for the player's agent. Any earlier one stops working. */
  agentKey: (player: string) => call<{ key: string }>('POST', 'key', undefined, player),
  /** Allows the agent kit on this computer to fetch a key, with a code that works once. */
  connect: (challenge: string, player: string) => call<{ code: string }>('POST', 'connect', { challenge }, player),
  /** What an app at /mcp asks for, as it came in the address. */
  asks: (query: string) => call<{ name: string; host: string; local: boolean }>('GET', `authorize?${query}`),
  /** The player's answer. Tells where the app wants the browser to go. */
  authorize: (query: string, player: string | null) => call<{ to: string }>('POST', 'authorize', { query, allow: player !== null }, player ?? undefined),
  apps: () => call<{ id: string; name: string; host: string; since: number }[]>('GET', 'apps'),
  disconnect: (id: string, player: string) => call('DELETE', `apps/${encodeURIComponent(id)}`, undefined, player),
  signOut: () => call('POST', 'logout'),
  /** `garage`: the versions of the robots that this browser has. The server refuses if it has others, which would be lost. */
  forget: (player: string, garage: Record<string, string>) => call('DELETE', 'me', { garage }, player, 15_000),
  board: () => call<RankedRobot[]>('GET', 'board'),
  mine: () => call<OnlineRobot[]>('GET', 'robots'),
  async matchups(): Promise<Matchups> {
    const { ids, names, pairs } = await call<{ ids: string[]; names: string[]; pairs: [number, number, number, number, number][] }>('GET', 'matchups'), all: Matchups = new Map(ids.map(id => [id, new Map()]));
    for (const [a, b, won, drawn, lost] of pairs) {
      all.get(ids[a])!.set(ids[b], { id: ids[b], name: names[b], won, drawn, lost });
      all.get(ids[b])!.set(ids[a], { id: ids[a], name: names[a], won: lost, drawn, lost: won });
    }
    return all;
  },
  profile: (id: string) => call<Profile>('GET', `profile/${encodeURIComponent(id)}`),
  /** The latest fights: everyone's, or all of one robot's. */
  fights: (robot?: string) => call<MatchRecord[]>('GET', `fights${robot ? `?robot=${encodeURIComponent(robot)}` : ''}`),
  fight: (id: string) => call<OnlineFight>('GET', `fights/${encodeURIComponent(id)}`),
  /** Takes a robot off the leaderboard. */
  retire: (id: string) => call('DELETE', `robots/${encodeURIComponent(id)}`),
  fighter: (id: string) => call<Fighter>('GET', `robots/${encodeURIComponent(id)}`),
  /** A ranked fight. The robot goes along as it is now, so the leaderboard always has its latest build and training. */
  challenge: (r: RobotRecord, player: string) => call<OnlineFight>('POST', `robots/${encodeURIComponent(r.id)}/fight`, { robot: JSON.parse(exportRobot(r)) }, player),
};

export interface Standings { board: RankedRobot[]; mine: OnlineRobot[]; /** The leaderboard entry of a robot in the garage or a built-in robot. */ of(r: Pick<RobotRecord, 'id' | 'owner'>): OnlineRobot | undefined }
/** Everyone's ratings, or null while the server can't be reached: the garage and friendly fights work without it. */
export async function standings(): Promise<Standings | null> {
  try {
    const [board, mine] = await Promise.all([online.board(), online.mine()]);
    return { board, mine, of: r => (r.owner === 'me' ? mine.find(x => x.source === r.id) : board.find(x => x.id === r.id)) };
  } catch (e) { console.warn('No ratings.', e); return null; }
}
