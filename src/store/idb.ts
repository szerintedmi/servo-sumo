import { START_ELO, updateElo } from '../core/elo.ts';
import { loadHouse } from './house-robots.ts';
import { brainProblem } from './transfer.ts';
import type { MatchInput, MatchRecord, MatchSide, Rating, ReplayData, RobotPatch, RobotRecord, RobotStore } from './types.ts';

const done = <T>(r: IDBRequest<T>) => new Promise<T>((ok, fail) => { r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error); });
const committed = (t: IDBTransaction) => new Promise<void>((ok, fail) => { t.oncomplete = () => ok(); t.onabort = () => fail(t.error ?? new Error('Could not save.')); });
const FRESH: Rating = { elo: START_ELO, wins: 0, losses: 0, draws: 0, matches: 0 };
type HouseRating = Rating & { id: string };
type StoredReplay = ReplayData & { id: string; at: number };
/** Replays carry two brains each, so only the newest are kept. Results stay forever. */
const KEEP_REPLAYS = 30;

/** Training saved by another version of the game may not fit any more. Such a robot counts as untrained. */
function readable(r: RobotRecord): RobotRecord { return r.brain && brainProblem(r.brain) ? { ...r, brain: null, outdated: true } : r; }

/** Keeps everything in this browser. `robots` holds the player's own; `house` only the ratings house robots earned here. */
export class IdbStore implements RobotStore {
  private db: Promise<IDBDatabase>;
  private house: Promise<RobotRecord[]>;

  constructor(name = 'servo-sumo') {
    const req = indexedDB.open(name, 2);
    req.onupgradeneeded = e => {
      const db = req.result;
      if (e.oldVersion < 1) {
        db.createObjectStore('robots', { keyPath: 'id' });
        db.createObjectStore('house', { keyPath: 'id' });
        db.createObjectStore('matches', { keyPath: 'id' }).createIndex('at', 'at');
      }
      if (e.oldVersion < 2) db.createObjectStore('replays', { keyPath: 'id' }).createIndex('at', 'at');
    };
    this.db = new Promise((ok, fail) => {
      req.onsuccess = () => { req.result.onversionchange = () => req.result.close(); ok(req.result); };
      req.onerror = () => fail(req.error);
      req.onblocked = () => fail(new Error('An older version of the game is open in another tab. Close that tab, then reload this one.'));
    });
    this.house = loadHouse();
  }

  async robots(): Promise<RobotRecord[]> {
    const [db, house] = await Promise.all([this.db, this.house]), t = db.transaction(['robots', 'house']);
    const [mine, rated] = await Promise.all([done<RobotRecord[]>(t.objectStore('robots').getAll()), done<HouseRating[]>(t.objectStore('house').getAll())]);
    const by = new Map(rated.map(r => [r.id, r]));
    return [...mine.map(readable).sort((a, b) => a.createdAt - b.createdAt), ...house.map(h => ({ ...h, ...by.get(h.id) }))];
  }
  async robot(id: string) { return (await this.robots()).find(r => r.id === id) ?? null; }

  async create(r: Pick<RobotRecord, 'name' | 'design' | 'brain'>): Promise<RobotRecord> {
    const now = Date.now();
    const rec: RobotRecord = { id: crypto.randomUUID(), owner: 'me', name: r.name, design: structuredClone(r.design), brain: structuredClone(r.brain), ...FRESH, createdAt: now, updatedAt: now };
    const t = (await this.db).transaction('robots', 'readwrite');
    t.objectStore('robots').add(rec);
    await committed(t);
    return rec;
  }

  async update(id: string, patch: RobotPatch): Promise<RobotRecord> {
    const t = (await this.db).transaction('robots', 'readwrite'), s = t.objectStore('robots'), end = committed(t);
    const old = await done<RobotRecord | undefined>(s.get(id));
    if (!old) throw new Error('This robot no longer exists.');
    const rec = { ...old, ...patch, updatedAt: Date.now() };
    s.put(rec);
    await end;
    return readable(rec);
  }

  async remove(id: string) {
    const t = (await this.db).transaction('robots', 'readwrite');
    t.objectStore('robots').delete(id);
    await committed(t);
  }

  async matches(limit = 50): Promise<MatchRecord[]> {
    const t = (await this.db).transaction(['matches', 'replays']), out: MatchRecord[] = [];
    const kept = new Set(await done(t.objectStore('replays').getAllKeys()));
    return new Promise((ok, fail) => {
      const r = t.objectStore('matches').index('at').openCursor(null, 'prev');
      r.onerror = () => fail(r.error);
      r.onsuccess = () => { const c = r.result; if (!c || out.length >= limit) ok(out); else { out.push({ ...c.value, replayable: kept.has(c.value.id) }); c.continue(); } };
    });
  }

  async replay(id: string) {
    const t = (await this.db).transaction(['matches', 'replays']);
    const [match, data] = await Promise.all([done<MatchRecord | undefined>(t.objectStore('matches').get(id)), done<StoredReplay | undefined>(t.objectStore('replays').get(id))]);
    return match && data ? { match, data: { fighters: data.fighters, rules: data.rules } } : null;
  }

  async recordMatch(m: MatchInput): Promise<MatchRecord> {
    const [db, house] = await Promise.all([this.db, this.house]);
    const t = db.transaction(['robots', 'house', 'matches', 'replays'], 'readwrite'), end = committed(t), ms = t.objectStore('matches');
    const seen = await done<MatchRecord | undefined>(ms.get(m.id));
    if (seen) return seen;
    const sides = await Promise.all(m.robots.map(async id => {
      const h = house.find(x => x.id === id), store = t.objectStore(h ? 'house' : 'robots');
      const saved = await done<RobotRecord | HouseRating | undefined>(store.get(id));
      if (!saved && !h) return null;
      const name = h ? h.name : (saved as RobotRecord).name;
      const base: Rating = saved ?? { elo: h!.elo, wins: 0, losses: 0, draws: 0, matches: 0 };
      return { id, name, store, saved, base };
    }));
    const [a, b] = sides;
    if (!a || !b) { t.abort(); await end.catch(() => {}); throw new Error('One of these robots no longer exists.'); }
    // A physics glitch is nobody's fault, so it never touches the ratings.
    const counts = m.ranked && m.reason !== 'glitch' && a.id !== b.id;
    const score = m.winner === null ? .5 : m.winner === 0 ? 1 : 0;
    const next = counts ? updateElo(a.base, b.base, score) : [a.base.elo, b.base.elo];
    if (counts) [a, b].forEach((s, i) => {
      const { elo: _, ...old } = s.base, won = m.winner === i, drew = m.winner === null;
      const rating: Rating = { elo: next[i], matches: old.matches + 1, wins: old.wins + +won, draws: old.draws + +drew, losses: old.losses + +(!won && !drew) };
      s.store.put({ ...s.saved, id: s.id, ...rating });
    });
    const side = (s: NonNullable<typeof a>, i: number): MatchSide => ({ id: s.id, name: s.name, eloBefore: s.base.elo, eloAfter: next[i] });
    const rec: MatchRecord = { id: m.id, at: Date.now(), seed: m.seed, ranked: counts, sides: [side(a, 0), side(b, 1)], winner: m.winner, reason: m.reason, time: m.time };
    ms.put(rec);
    const replays = t.objectStore('replays');
    replays.put({ id: m.id, at: rec.at, fighters: m.fighters, rules: m.rules } satisfies StoredReplay);
    let seenReplays = 0;
    const old = replays.index('at').openCursor(null, 'prev');
    old.onsuccess = () => { const c = old.result; if (!c) return; if (++seenReplays > KEEP_REPLAYS) c.delete(); c.continue(); };
    await end;
    return rec;
  }
}
