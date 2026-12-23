import { type Check, verdict } from '../core/keep.ts';
import { type Course, type Lap, teach } from '../core/lessons.ts';
import type { Brain } from '../core/policy.ts';
import type { WorkerPool } from './protocol.ts';

/** Training that an agent asked for over the server's MCP address. */
export interface WorkJob extends Course { id: string; robot: string; of: number }
export interface Claim { job: WorkJob | null; /** Another window or program is already training. */ busy?: boolean; game: string }
/** What the server can't be asked again about, such as a link that has expired. */
export class Final extends Error {}

export interface RunnerOptions {
  /** Sends one request to /api/work. Throws `Final` if trying again is no use. */
  call(path: string, body: object): Promise<any>;
  pool(): WorkerPool;
  /** The game this program was made for, if it knows. */
  game?: string;
  signal: AbortSignal;
  /** Nothing to do right now. False ends the runner. */
  idle(busy: boolean): boolean;
  begin(job: WorkJob): void;
  lap(job: WorkJob, l: Lap): void;
  /** `note`: what went wrong, or which brain was kept. */
  end(job: WorkJob, state: 'finished' | 'stopped' | 'failed', note?: string): void;
  /** How long to wait after a failed request, in ms. */
  pause?: number;
}

/** Does the training for a player's agent on this computer, one job after another. The server only hands out the work and keeps the results. */
export async function run(o: RunnerOptions): Promise<void> {
  const runner = crypto.randomUUID(), { signal, pause = 3000 } = o;
  let game = o.game;
  async function call(path: string, body: object, tries: number): Promise<any> {
    for (let i = 1; ; i++) {
      try { return await o.call(path, { runner, ...body }); } catch (e) {
        if (e instanceof Final || i >= tries || signal.aborted) throw e;
        await new Promise(ok => setTimeout(ok, pause));
      }
    }
  }
  let idle = false;
  while (!signal.aborted) {
    // Once there is nothing to do, the server holds this request until there is work, so a page in the background needs no timer, which browsers slow down.
    const c = await call('', { wait: idle, game, finishes: true }, Infinity) as Claim;
    game ??= c.game;
    // Learned under other physics, a brain would be worth little. The server gives no job to a runner that names another game.
    if (c.game !== game) throw new Final('The game has been updated.');
    idle = !c.job;
    if (!c.job) { if (!o.idle(!!c.busy)) return; continue; }
    await one(c.job);
  }
  async function one(job: WorkJob) {
    const pool = o.pool(), from = performance.now(), seconds = () => Math.round((performance.now() - from) / 1000);
    let off = false, stopping = false, last = 0, at = job.done ?? 0;
    const result: { check?: Check; kept?: number; brain?: Brain } = {};
    // Leaving early hands the job back at once, because a closing page gets no time for more. It goes on from the last checkpoint.
    const halt = () => { off = true; void call(job.id, { state: 'queued' }, 1).catch(() => {}); pool.dispose(); };
    const report = async (body: object, tries: number) => { const { go, stop } = await call(job.id, body, tries); if (!go) off = true; if (stop) stopping = true; };
    signal.addEventListener('abort', halt);
    o.begin(job);
    try {
      await teach(pool, job, {
        stopped: () => off || stopping, gone: () => off, every: 5,
        async lap(l) {
          o.lap(job, l); at = l.round;
          // Also how it learns that it should stop, so that takes up to two seconds and the round it is in then.
          // A missed progress report costs nothing. The next one, or a checkpoint, makes up for it.
          if (performance.now() - last > 2000) { last = performance.now(); await report({ ...l, seconds: seconds() }, 1).catch(e => { if (e instanceof Final) throw e; }); }
        },
        // Sent with the last word, so that a job which is handed on before that doesn't lose rounds.
        checked(check, brain, kept) { Object.assign(result, { check, kept, ...(check.back && { brain }) }); },
        keep: async (brain, round, began) => {
          if (off) return;
          // The server keeps the brain that a drill began with, for whoever may have to finish it and check it.
          await report({ brain, round, seconds: seconds(), began: began.round }, 40);
        },
      });
      if (!off) await report({ state: 'finished', ...result, seconds: seconds() }, 40);
      o.end(job, off || stopping ? 'stopped' : 'finished', off || !result.check ? undefined : verdict(result.check, result.kept!, at));
    } catch (e) {
      if (e instanceof Final) throw e;
      if (!off) await call(job.id, { state: 'failed', error: (e as Error).message }, 2).catch(() => {});
      o.end(job, 'failed', (e as Error).message);
    } finally { signal.removeEventListener('abort', halt); pool.dispose(); }
  }
}
