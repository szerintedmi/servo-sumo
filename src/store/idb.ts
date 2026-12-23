import type { Local, Saved } from './sync.ts';

const done = <T>(r: IDBRequest<T>) => new Promise<T>((ok, fail) => { r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error); });
const committed = (t: IDBTransaction) => new Promise<void>((ok, fail) => { t.oncomplete = () => ok(); t.onabort = () => fail(t.error ?? new Error('Could not save.')); });
const OWNER_KEY = 'servo-sumo-owner', LEAVING_KEY = 'servo-sumo-leaving';

/** This browser's copy of the garage. */
export class IdbLocal implements Local {
  private db: Promise<IDBDatabase>;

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
  }
  async all() { return done<Saved[]>((await this.db).transaction('robots').objectStore('robots').getAll()); }
  async put(...rs: Saved[]) {
    const t = (await this.db).transaction('robots', 'readwrite'), end = committed(t);
    for (const r of rs) t.objectStore('robots').put(r);
    await end;
  }
  async delete(id: string) {
    const t = (await this.db).transaction('robots', 'readwrite'), end = committed(t);
    t.objectStore('robots').delete(id);
    await end;
  }
  get owner() { return JSON.parse(localStorage.getItem(OWNER_KEY) ?? 'null') as Local['owner']; }
  set owner(o) { if (o) localStorage.setItem(OWNER_KEY, JSON.stringify(o)); else localStorage.removeItem(OWNER_KEY); }
  get leaving() { return JSON.parse(localStorage.getItem(LEAVING_KEY) ?? '[]') as string[]; }
  set leaving(ids) { if (ids.length) localStorage.setItem(LEAVING_KEY, JSON.stringify(ids)); else localStorage.removeItem(LEAVING_KEY); }
  /** Other tabs share the copy, so only one at a time may work on it. */
  alone<T>(fn: () => Promise<T>): Promise<T> { return navigator.locks.request('servo-sumo-garage', fn) as Promise<T>; }
}
