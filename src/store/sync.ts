import { structureErrors } from '../core/design.ts';
import { brainProblem, copyName, exportRobot, importRobot } from './transfer.ts';
import { Elsewhere, type RobotPatch, type RobotRecord, type RobotStore } from './types.ts';

/** A robot as this browser keeps it. */
export interface Saved extends RobotRecord {
  /** The server's version this one was made from. None: the server has never had it. */
  rev?: string | null;
  /** Changed since then. */
  dirty?: boolean;
  /** Deleted here, and the server does not know yet. */
  deleted?: boolean;
}
export interface Owner { id: string; guest: boolean }
export interface Local {
  all(): Promise<Saved[]>;
  put(...rs: Saved[]): Promise<void>;
  delete(id: string): Promise<void>;
  /** Who was playing when the server was last reached. */
  owner: Owner | null;
  /** Players whose account was to be deleted, without an answer. Kept, whoever plays next, until the server says they are gone or they are back. */
  leaving: string[];
  alone<T>(fn: () => Promise<T>): Promise<T>;
}
/** The garage on the server. Methods fail with a `status` if the server answered, and without one if it can't be reached. */
export interface Remote {
  /** `left`: players who may have been deleted. `gone`: those who were. */
  list(left: string[]): Promise<{ gone: string[]; player: Owner | null; robots: { id: string; rev: string }[]; training: { id: string; robot: string; round: number; of: number; stopping?: true } | null }>;
  get(id: string): Promise<Pick<RobotRecord, 'name' | 'design' | 'brain' | 'createdAt'> & { rev: string }>;
  put(id: string, robot: string, base: string | null, player: string): Promise<{ rev: string }>;
  remove(id: string, base: string, player: string): Promise<unknown>;
  stop(id: string, training: string, player: string, now: boolean): Promise<unknown>;
}
const statusOf = (e: unknown) => (e as { status?: number }).status;
const CHANGED = 409, LOCKED = 423;
/** The server's final word on a robot, as opposed to trouble on the way there or another player being signed in. */
const refusal = (s: number | undefined) => s === 400 || s === 413;

/**
 * Robots saved by another version of the game are not converted. One whose training no longer fits counts as untrained;
 * one with parts that no longer exist is marked, so that nothing tries to build it.
 */
function readable<T extends RobotRecord>(r: T): T {
  if (structureErrors(r.design, Infinity).length) return { ...r, unusable: true };
  return r.brain && brainProblem(r.brain) ? { ...r, brain: null, outdated: true } : r;
}
/** Same name, build and training, whatever order the fields are in. */
function same(a: RobotRecord, b: Pick<RobotRecord, 'name' | 'design' | 'brain'>): boolean {
  const plain = (r: typeof b) => { try { return JSON.stringify(importRobot(exportRobot(r as RobotRecord))); } catch { return JSON.stringify([r.name, r.design, r.brain]); } };
  return plain(readable(a)) === plain(b);
}
const foreign = () => new Error('Someone else is playing now, and this robot is not in their garage. Sign in as before to go on.');
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The player's one garage. The server has it, so that every browser and agent of the player works on the same robots. This
 * browser keeps a copy to go on without a connection, and robots made before there was a player, which join the garage once
 * there is one. If a robot was changed both here and elsewhere in the meantime, both versions stay.
 */
export class SyncedStore implements RobotStore {
  private training: { id: string; robot: string; round: number; of: number; stopping?: true } | null = null;
  private local: Local;
  private remote: Remote;
  private house: Promise<RobotRecord[]>;
  constructor(local: Local, remote: Remote, house: Promise<RobotRecord[]>) { this.local = local; this.remote = remote; this.house = house; }

  private async mine() { const me = this.local.owner?.id ?? null; return (await this.local.all()).filter(r => (r.player ?? null) === me && !r.deleted); }
  private show = (r: Saved): RobotRecord => ({ ...readable(r), ...(this.training?.robot === r.id && { training: { id: this.training.id, round: this.training.round, of: this.training.of, ...(this.training.stopping && { stopping: true as const }) } }) });

  async robots(): Promise<RobotRecord[]> {
    const [mine, house] = await Promise.all([this.local.alone(async () => { await this.sync(); return this.mine(); }), this.house]);
    return [...mine.map(this.show).sort((a, b) => a.createdAt - b.createdAt), ...house];
  }
  async robot(id: string) { return (await this.robots()).find(r => r.id === id) ?? null; }

  private elsewhere(name: string, what: 'changed' | 'deleted') { return new Elsewhere(`${name} has been ${what} elsewhere, by your agent or in another window.`, this.local.owner?.id ?? null); }
  /** The robot in the garage of whoever is playing. None if it was deleted. Throws if it belongs to another player. `player`: whose it was when the page read it, which is all there is to go by once it is deleted. */
  private async own(id: string, player: string | null | undefined): Promise<Saved | undefined> {
    const r = (await this.local.all()).find(r => r.id === id);
    const whose = r ? r.player ?? null : player;
    if (whose !== undefined && whose !== (this.local.owner?.id ?? null)) throw foreign();
    return r?.deleted ? undefined : r;
  }

  async create(r: Pick<RobotRecord, 'name' | 'design' | 'brain'> & { id?: string }, owner?: string | null): Promise<RobotRecord> {
    return this.local.alone(async () => {
      const now = Date.now();
      await this.sync();
      if (owner !== undefined && owner !== (this.local.owner?.id ?? null)) throw foreign();
      if (r.id && await this.own(r.id, undefined)) throw new Error('This robot is already in your garage.');
      const rec: Saved = { id: r.id ?? crypto.randomUUID(), owner: 'me', name: r.name, design: structuredClone(r.design), brain: structuredClone(r.brain), createdAt: now, updatedAt: now, player: this.local.owner?.id ?? null, rev: null, dirty: true };
      await this.local.put(rec);
      return this.show(await this.push(rec).catch(() => rec));
    });
  }

  async update(id: string, patch: RobotPatch, was?: Pick<RobotRecord, 'design' | 'brain' | 'player'>): Promise<RobotRecord> {
    return this.local.alone(async () => {
      let name = (await this.mine()).find(r => r.id === id)?.name ?? 'This robot';
      // An agent can get in between looking and saving. Then look again.
      for (let i = 0; ; i++) {
        await this.sync();
        const old = await this.own(id, was?.player), now = old && readable(old);
        if (!old || !now) throw this.elsewhere(name, 'deleted');
        name = old.name;
        if (was && (!equal(now.design, was.design) || (patch.brain !== undefined && !equal(now.brain, was.brain)))) throw this.elsewhere(name, 'changed');
        const rec: Saved = { ...old, ...patch, updatedAt: Date.now(), dirty: true };
        await this.local.put(rec);
        try { return this.show(await this.push(rec)); } catch (e) {
          const s = statusOf(e);
          if (s !== CHANGED && s !== LOCKED) return this.show(rec);
          await this.local.put(old);
          if (s === LOCKED || i) throw new Elsewhere((e as Error).message, this.local.owner?.id ?? null);
        }
      }
    });
  }

  async remove(id: string, was: Pick<RobotRecord, 'name' | 'design' | 'brain' | 'player'>) {
    await this.local.alone(async () => {
      await this.sync();
      const r = await this.own(id, was.player);
      if (!r) return;
      const now = readable(r);
      if (now.name !== was.name || !equal(now.design, was.design) || !equal(now.brain, was.brain)) throw this.elsewhere(was.name, 'changed');
      if (r.player && r.rev) {
        try { await this.remote.remove(id, r.rev, r.player); } catch (e) {
          if (statusOf(e) === LOCKED || statusOf(e) === CHANGED) throw new Elsewhere((e as Error).message, r.player);
          await this.local.put({ ...r, deleted: true });
          return;
        }
      }
      await this.local.delete(id);
    });
  }
  async stop(id: string, training: string, now = false) { const me = this.local.owner; if (me) await this.remote.stop(id, training, me.id, now); }
  async leave() { await this.local.alone(async () => { this.local.owner = null; this.training = null; }); }
  async release(forget: (safe: Record<string, string>) => Promise<unknown>) {
    await this.local.alone(async () => {
      await this.sync(true);
      const { player, robots } = await this.remote.list([]), here = await this.local.all();
      if (!player || player.id !== this.local.owner?.id) throw new Error('You are signed in as someone else now.');
      if (!robots.every(r => here.some(x => x.id === r.id && x.player === player.id && x.rev === r.rev && !x.deleted))) throw new Error('Your garage has just changed. Try again.');
      const others = this.local.leaving.filter(x => x !== player.id);
      this.local.leaving = [...others, player.id];
      try { await forget(Object.fromEntries(robots.map(r => [r.id, r.rev]))); } catch (e) {
        // Without an answer from the server itself it may have happened. The next time it is reached will tell.
        if ((statusOf(e) ?? 500) < 500) this.local.leaving = others;
        throw e;
      }
      await this.disown(player.id);
      this.local.leaving = others; this.local.owner = null; this.training = null;
    });
  }
  private async disown(player: string | undefined) {
    if (player) await this.local.put(...(await this.local.all()).filter(r => r.player === player).map(r => ({ ...r, player: null })));
  }

  /** Sends a robot to the server and notes that it is there. */
  private async push(r: Saved): Promise<Saved> {
    if (!r.player) return r;
    let next: Saved;
    try { next = { ...r, rev: (await this.remote.put(r.id, exportRobot(readable(r)), r.rev ?? null, r.player)).rev, dirty: false, held: undefined }; } catch (e) {
      if (!refusal(statusOf(e))) throw e;
      next = { ...r, held: (e as Error).message };
    }
    await this.local.put(next);
    return next;
  }
  private async pull(id: string, player: string, old?: Saved) {
    const v = await this.remote.get(id).catch(e => { if (statusOf(e) === 404) return null; throw e; });
    if (v) await this.local.put({ id, owner: 'me', ...v, createdAt: old?.createdAt ?? v.createdAt, updatedAt: Date.now(), player, dirty: false });
  }

  /** Brings this browser and the server to the same state. Without a connection everything stays as it is. `strict`: fails if it can't. */
  private async sync(strict = false): Promise<void> {
    this.training = null;
    try {
      const before = this.local.owner, { player, robots, training, gone } = await this.remote.list(this.local.leaving);
      for (const id of gone) await this.disown(id);
      this.local.leaving = this.local.leaving.filter(id => !gone.includes(id) && id !== player?.id);
      // A guest who is gone has signed in to an account, or can never come back. The robots stay with whoever is here now.
      if (before?.guest && before.id !== player?.id) await this.disown(before.id);
      this.local.owner = player; this.training = training;
      if (!player) return;
      const there = new Map(robots.map(r => [r.id, r.rev])), here = (await this.local.all()).filter(r => !r.player || r.player === player.id).sort((a, b) => a.createdAt - b.createdAt);
      await Promise.all(robots.filter(r => !here.some(x => x.id === r.id)).map(r => this.pull(r.id, player.id)));
      for (const r of here) {
        const rev = there.get(r.id) ?? null, joins = !r.player, unsent = joins && rev === null || r.dirty || !r.rev;
        if (r.deleted) {
          const ok = rev === null || (rev === r.rev && await this.remote.remove(r.id, rev, player.id).then(() => true, e => { const s = statusOf(e); if (s !== LOCKED && s !== CHANGED) throw e; return false; }));
          // If it was changed elsewhere after that, somebody still wants it, and it comes back.
          await this.local.delete(r.id);
          if (!ok) await this.pull(r.id, player.id);
        } else if (!unsent) {
          if (rev === null) await this.local.delete(r.id);
          else if (rev !== r.rev) await this.pull(r.id, player.id, r);
          else if (joins) await this.local.put({ ...r, player: player.id });
        } else if (rev === null || rev === (r.rev ?? null)) await this.join({ ...r, player: player.id, rev, dirty: true });
        else {
          const v = await this.remote.get(r.id), theirs: Saved = { id: r.id, owner: 'me', ...v, createdAt: r.createdAt, updatedAt: Date.now(), player: player.id, dirty: false };
          if (same(r, v)) { await this.local.put(theirs); continue; }
          // Both are stored at once, before the copy is sent. If that fails, it is the same copy that is sent next time.
          const copy: Saved = { ...r, id: crypto.randomUUID(), name: copyName(r.name), player: player.id, rev: null, dirty: true };
          await this.local.put(theirs, copy);
          await this.join(copy);
        }
      }
    } catch (e) {
      if (strict) throw e;
      console.warn('The garage is not up to date with the server.', e);
    }
  }
  /** Saves here first, then there. If someone was faster, or an agent is training it, the next time settles it. */
  private async join(r: Saved) {
    await this.local.put(r);
    await this.push(r).catch(e => { const s = statusOf(e); if (s !== CHANGED && s !== LOCKED) throw e; });
  }
}
