import { structureErrors } from '../core/design.ts';
import { loadHouse } from './house-robots.ts';
import { brainProblem } from './transfer.ts';
import type { RobotPatch, RobotRecord, RobotStore } from './types.ts';

const done = <T>(r: IDBRequest<T>) => new Promise<T>((ok, fail) => { r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error); });
const committed = (t: IDBTransaction) => new Promise<void>((ok, fail) => { t.oncomplete = () => ok(); t.onabort = () => fail(t.error ?? new Error('Could not save.')); });

/**
 * Robots saved by another version of the game are not converted. One whose training no longer fits counts as untrained;
 * one with parts that no longer exist is marked, so that nothing tries to build it.
 */
function readable(r: RobotRecord): RobotRecord {
  if (structureErrors(r.design, Infinity).length) return { ...r, unusable: true };
  return r.brain && brainProblem(r.brain) ? { ...r, brain: null, outdated: true } : r;
}

/** Keeps the player's robots in this browser. */
export class IdbStore implements RobotStore {
  private db: Promise<IDBDatabase>;
  private house: Promise<RobotRecord[]>;

  constructor(name = 'servo-sumo') {
    const req = indexedDB.open(name, 3);
    req.onupgradeneeded = () => {
      const db = req.result, has = db.objectStoreNames;
      if (!has.contains('robots')) db.createObjectStore('robots', { keyPath: 'id' });
      // Before version 3 fights and ratings were kept here too.
      for (const old of ['house', 'matches', 'replays']) if (has.contains(old)) db.deleteObjectStore(old);
    };
    this.db = new Promise((ok, fail) => {
      req.onsuccess = () => { req.result.onversionchange = () => req.result.close(); ok(req.result); };
      req.onerror = () => fail(req.error);
      req.onblocked = () => fail(new Error('An older version of the game is open in another tab. Close that tab, then reload this one.'));
    });
    this.house = loadHouse();
  }

  async robots(): Promise<RobotRecord[]> {
    const [db, house] = await Promise.all([this.db, this.house]);
    const mine = await done<RobotRecord[]>(db.transaction('robots').objectStore('robots').getAll());
    return [...mine.map(readable).sort((a, b) => a.createdAt - b.createdAt), ...house];
  }
  async robot(id: string) { return (await this.robots()).find(r => r.id === id) ?? null; }

  async create(r: Pick<RobotRecord, 'name' | 'design' | 'brain'>): Promise<RobotRecord> {
    const now = Date.now();
    const rec: RobotRecord = { id: crypto.randomUUID(), owner: 'me', name: r.name, design: structuredClone(r.design), brain: structuredClone(r.brain), createdAt: now, updatedAt: now };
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
}
