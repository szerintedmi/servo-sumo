import { beforeEach, describe, expect, test, vi } from 'vitest';
import { HOUSE } from '../src/core/house.ts';
import { robotXml } from '../src/core/mjcf.ts';
import { newBrain } from '../src/core/policy.ts';
import { type Local, type Owner, type Remote, type Saved, SyncedStore } from '../src/store/sync.ts';
import { Elsewhere } from '../src/store/types.ts';

const design = HOUSE[0].design, other = HOUSE[1].design, brainOf = (n: number) => ({ ...newBrain(robotXml(design, 'a').motors, 1), generations: n });
const status = (s: number) => Object.assign(new Error(`status ${s}`), { status: s });

/** The server's side of the garage, and whether it can be reached. */
class Server implements Remote {
  online = true; player: Owner | null = null; full = false; n = 0; /** Loses the answer to the next upload. */ lose = false; /** Something that happens just before a deletion arrives. */ before?: () => void; broken = ''; gone = new Set<string>();
  robots = new Map<string, { name: string; design: typeof design; brain: ReturnType<typeof brainOf> | null; rev: string; createdAt: number }>();
  training: { id: string; robot: string; round: number; of: number } | null = null;
  private reach() { if (!this.online) throw new Error('offline'); }
  /** What an agent or another browser does. */
  set(id: string, name: string, brain = brainOf(1), d = design) { this.robots.set(id, { name, design: d, brain, rev: `v${++this.n}`, createdAt: this.n }); }
  async list(left: string[]) { this.reach(); return { gone: left.filter(x => this.gone.has(x)), player: this.player, robots: this.player ? [...this.robots].map(([id, r]) => ({ id, rev: r.rev })) : [], training: this.training }; }
  async get(id: string) { this.reach(); if (this.broken === id) throw new Error('broken'); const r = this.robots.get(id); if (!r) throw status(404); return structuredClone(r); }
  async put(id: string, robot: string, base: string | null) {
    this.reach();
    if ((this.robots.get(id)?.rev ?? null) !== base) throw status(409);
    if (this.training?.robot === id) throw status(423);
    if (this.full && !base) throw status(400);
    const r = JSON.parse(robot);
    this.set(id, r.name, r.brain, r.design);
    if (this.lose) { this.lose = false; throw new Error('lost'); }
    return { rev: this.robots.get(id)!.rev };
  }
  async remove(id: string, base: string) { this.reach(); this.before?.(); if (this.robots.has(id) && this.robots.get(id)!.rev !== base) throw status(409); if (this.training?.robot === id) throw status(423); this.robots.delete(id); }
  async stop(id: string, training: string) { this.reach(); if (this.training?.robot === id && this.training.id === training) this.training = null; }
}
class Memory implements Local {
  map = new Map<string, Saved>(); owner: Owner | null = null; leaving: string[] = [];
  async all() { return structuredClone([...this.map.values()]); }
  async put(...rs: Saved[]) { for (const r of rs) this.map.set(r.id, structuredClone(r)); }
  async delete(id: string) { this.map.delete(id); }
  alone<T>(fn: () => Promise<T>) { return fn(); }
}
let server: Server, store: SyncedStore;
const browser = () => new SyncedStore(new Memory(), server, Promise.resolve([]));
const names = async (s = store) => (await s.robots()).map(r => r.name).sort();
const ann = { id: 'ann', guest: true }, make = (name: string, s = store) => s.create({ name, design, brain: brainOf(1) });
beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); server = new Server(); store = browser(); });

describe('the garage', () => {
  test('is in the browser until there is a player, then on the server under the same ids', async () => {
    const r = await make('Bot');
    expect(server.robots.size).toBe(0);
    server.player = ann;
    expect(await names()).toEqual(['Bot']);
    expect([...server.robots.keys()]).toEqual([r.id]);
  });
  test('is the same for agents and every browser', async () => {
    server.player = ann;
    server.set('x', 'Iron Ann');
    const second = browser();
    expect(await names()).toEqual(['Iron Ann']); expect(await names(second)).toEqual(['Iron Ann']);
    await store.update('x', { name: 'Tin Ann' });
    expect(await names(second)).toEqual(['Tin Ann']);
    await second.remove('x', (await second.robot('x'))!);
    expect(await names()).toEqual([]);
  });
  test('refuses to save over what happened elsewhere, but a new name is no obstacle', async () => {
    server.player = ann;
    const r = await make('Bot');
    server.set(r.id, 'Renamed', brainOf(1));
    const now = await store.update(r.id, { brain: brainOf(5) }, r);
    expect(now).toMatchObject({ name: 'Renamed', brain: { generations: 5 } });
    server.set(r.id, 'Renamed', brainOf(9));
    await expect(store.update(r.id, { brain: brainOf(6) }, now)).rejects.toThrow(Elsewhere);
    server.set(r.id, 'Renamed', newBrain(robotXml(other, 'a').motors, 1), other);
    await expect(store.update(r.id, { design }, now)).rejects.toThrow(Elsewhere);
    expect(server.robots.get(r.id)!.design).toEqual(other);
  });
  test('locks a robot in training, and unlocks it when that is stopped', async () => {
    server.player = ann;
    const r = await make('Bot');
    server.training = { id: 't2', robot: r.id, round: 2, of: 9 };
    expect(await store.robot(r.id)).toMatchObject({ training: { id: 't2', round: 2, of: 9 } });
    await expect(store.update(r.id, { brain: brainOf(5) }, r)).rejects.toThrow(Elsewhere);
    await expect(store.remove(r.id, r)).rejects.toThrow(Elsewhere);
    expect((await store.robot(r.id))!.brain!.generations).toBe(1);
    // One that is over by now has nothing to do with this one.
    await store.stop(r.id, 't1');
    expect((await store.robot(r.id))!.training).toBeTruthy();
    await store.stop(r.id, 't2');
    expect((await store.update(r.id, { brain: brainOf(5) }, r)).brain!.generations).toBe(5);
  });
});

describe('deleting', () => {
  test('takes only what the player saw', async () => {
    server.player = ann;
    const r = await make('Bot');
    server.set(r.id, 'Bot', brainOf(9));
    await expect(store.remove(r.id, r)).rejects.toThrow(Elsewhere);
    server.set(r.id, 'Renamed', brainOf(9));
    await expect(store.remove(r.id, { ...r, brain: brainOf(9) })).rejects.toThrow(Elsewhere);
    const now = (await store.robot(r.id))!;
    server.before = () => { server.before = undefined; server.set(r.id, 'Bot', brainOf(10)); };
    await expect(store.remove(r.id, now)).rejects.toThrow(Elsewhere);
    expect(server.robots.get(r.id)!.brain!.generations).toBe(10);
    await store.remove(r.id, (await store.robot(r.id))!);
    expect(server.robots.size).toBe(0);
  });
  test('elsewhere is a conflict for whoever still works on it', async () => {
    server.player = ann;
    const r = await make('Bot');
    server.robots.clear();
    await expect(store.update(r.id, { brain: brainOf(5) }, r)).rejects.toThrow(Elsewhere);
  });
});

describe('without a connection', () => {
  test('everything works, and is sent later', async () => {
    server.player = ann;
    const a = await make('A'), b = await make('B');
    server.online = false;
    await store.update(a.id, { brain: brainOf(7) }, a); await store.remove(b.id, b); await make('C');
    expect(await names()).toEqual(['A', 'C']);
    server.online = true;
    expect(await names()).toEqual(['A', 'C']);
    expect([...server.robots.values()].map(r => [r.name, r.brain!.generations])).toEqual([['A', 7], ['C', 1]]);
  });
  test('a robot changed on both sides becomes two', async () => {
    server.player = ann;
    const r = await make('Bot');
    server.online = false;
    await store.update(r.id, { brain: brainOf(7) }, r);
    server.set(r.id, 'Bot', brainOf(3)); server.online = true;
    expect(await names()).toEqual(['Bot', 'Bot copy']);
    expect((await store.robot(r.id))!.brain!.generations).toBe(3);
    expect([...server.robots.values()].map(x => x.brain!.generations).sort()).toEqual([3, 7]);
  });
  test('a conflict whose copy was sent but not confirmed leaves one copy', async () => {
    server.player = ann;
    const r = await make('Bot');
    server.online = false; await store.update(r.id, { brain: brainOf(7) }, r);
    server.set(r.id, 'Bot', brainOf(3)); server.online = true; server.lose = true;
    await store.robots();
    expect(await names()).toEqual(['Bot', 'Bot copy']);
    expect(server.robots.size).toBe(2);
  });
  test('a save whose answer got lost is not a conflict', async () => {
    server.player = ann;
    const r = await make('Bot');
    server.online = false;
    await store.update(r.id, { brain: brainOf(7) }, r);
    server.set(r.id, 'Bot', brainOf(7)); server.online = true;
    expect(await names()).toEqual(['Bot']);
  });
  test('a robot deleted here but changed elsewhere comes back', async () => {
    server.player = ann;
    const r = await make('Bot');
    server.online = false; await store.remove(r.id, r);
    server.set(r.id, 'Better', brainOf(3)); server.online = true;
    expect(await names()).toEqual(['Better']);
  });
});

describe('who is playing', () => {
  test('an account takes its robots along when it leaves, and gets them back', async () => {
    server.player = { id: 'acc', guest: false };
    await make('Mine');
    server.player = null;
    expect(await names()).toEqual([]);
    server.player = { id: 'acc', guest: false };
    expect(await names()).toEqual(['Mine']);
  });
  test('a guest\'s robots stay with whoever comes after, unsent changes included', async () => {
    server.player = ann;
    const r = await make('Bot');
    server.online = false; await store.update(r.id, { brain: brainOf(7) }, r); server.online = true;
    // The server has moved its copy into the account.
    server.player = { id: 'acc', guest: false };
    expect(await names()).toEqual(['Bot']);
    expect(server.robots.get(r.id)!.brain!.generations).toBe(7);
    const lost = browser();
    server.player = ann; await names(lost);
    server.player = null; server.robots.clear();
    expect(await names(lost)).toEqual(['Bot']);
  });
  test('deleting an account leaves the garage in this browser', async () => {
    server.player = { id: 'acc', guest: false };
    const r = await make('Bot');
    await store.release(async safe => { expect(safe).toEqual({ [r.id]: server.robots.get(r.id)!.rev }); server.player = null; server.robots.clear(); });
    expect(await names()).toEqual(['Bot']);
    server.player = ann;
    expect(await names()).toEqual(['Bot']);
    expect(server.robots.size).toBe(1);
  });
  test('an account is not deleted while part of the garage exists only on the server', async () => {
    server.player = { id: 'acc', guest: false };
    server.set('x', 'Agent-built'); server.broken = 'x';
    const forget = vi.fn(async () => {});
    await expect(store.release(forget)).rejects.toThrow('broken');
    server.online = false;
    await expect(store.release(forget)).rejects.toThrow('offline');
    expect(forget).not.toHaveBeenCalled();
    server.online = true; server.broken = '';
    await expect(store.release(async () => { throw status(409); })).rejects.toThrow();
    // Still theirs, so signing out hides it.
    await store.leave(); server.player = null;
    expect(await names()).toEqual([]);
  });
  test('the garage stays even if the answer to the deletion got lost', async () => {
    server.player = { id: 'acc', guest: false };
    await make('Bot');
    await expect(store.release(async () => { server.player = null; server.robots.clear(); server.gone.add('acc'); throw new Error('lost'); })).rejects.toThrow('lost');
    expect(await names()).toEqual(['Bot']);
  });
  test.each([{ id: 'other', guest: false }, null])('an account that was not deleted after all keeps its robots to itself, with %o playing next', async next => {
    const acc = { id: 'acc', guest: false };
    server.player = acc;
    const r = await make('Private'), theirs = new Map(server.robots);
    await expect(store.release(async () => { throw new Error('never arrived'); })).rejects.toThrow();
    server.player = next; server.robots.clear();
    expect(await names()).toEqual([]);
    server.player = { id: 'third', guest: true };
    expect(await names()).toEqual([]);
    expect(server.robots.size).toBe(0);
    server.player = acc; server.robots = theirs;
    expect((await store.robots()).map(x => x.id)).toEqual([r.id]);
  });
  test.each([undefined, 504])('a deletion without an answer (%s) is settled later, even after signing out offline', async code => {
    server.player = { id: 'acc', guest: false };
    await make('Bot');
    await expect(store.release(async () => { server.online = false; throw code ? status(code) : new Error('lost'); })).rejects.toThrow();
    await store.leave();
    expect(await names()).toEqual([]);
    // The server is back, but the request is still on its way.
    server.online = true; server.player = null;
    expect(await names()).toEqual([]);
    server.gone.add('acc'); server.robots.clear();
    expect(await names()).toEqual(['Bot']);
  });
  test('a robot deleted before the player changed is not offered to the next one', async () => {
    server.player = { id: 'acc', guest: false };
    const r = await make('Private');
    await store.remove(r.id, r);
    server.player = { id: 'other', guest: false };
    for (const go of [() => store.update(r.id, { brain: brainOf(5) }, r), () => store.remove(r.id, r)]) {
      const e = await go().catch(e => e);
      expect(e).not.toBeInstanceOf(Elsewhere); expect(e.message).toMatch(/Someone else is playing/);
    }
  });
  test('work on a robot never ends up with someone who signed in meanwhile', async () => {
    server.player = { id: 'acc', guest: false };
    const r = await make('Private');
    server.set(r.id, 'Private', brainOf(9));
    const why = await store.update(r.id, { brain: brainOf(5) }, r).catch(e => e);
    expect(why).toBeInstanceOf(Elsewhere);
    server.player = { id: 'other', guest: false }; server.robots.clear();
    // Not a deletion, which would offer to save a copy.
    const no = await store.update(r.id, { brain: brainOf(5) }, r).catch(e => e);
    expect(no).not.toBeInstanceOf(Elsewhere); expect(no.message).toMatch(/Someone else is playing/);
    await expect(store.remove(r.id, r)).rejects.toThrow(/Someone else/);
    await expect(store.create(r, why.owner)).rejects.toThrow(/Someone else/);
    expect(server.robots.size).toBe(0);
  });
  test('after signing out nothing of the account shows, even without a connection', async () => {
    server.player = { id: 'acc', guest: false };
    await make('Secret');
    await store.leave(); server.online = false;
    expect(await names()).toEqual([]);
    server.online = true;
    expect(await names()).toEqual(['Secret']);
  });
  test('a robot the server refuses stays here and says why', async () => {
    server.player = ann; server.full = true;
    expect((await make('Extra')).held).toBe('status 400');
    expect(await store.robots()).toMatchObject([{ name: 'Extra', held: 'status 400' }]);
    server.full = false;
    expect((await store.robots())[0].held).toBeUndefined();
  });
});
