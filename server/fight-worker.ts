import { Arena, type Break, type Outcome } from '../src/core/arena.ts';
import type { Design } from '../src/core/design.ts';
import { type Fighter, Match } from '../src/core/match.ts';
import { loadPhysics, type Mujoco } from '../src/core/physics.ts';

export type Job = { kind: 'fight'; fighters: [Fighter, Fighter]; seed: number } | { kind: 'weigh'; design: Design };
/** `breaks`: the parts that came off. */
export type Bout = Outcome & { breaks?: Pick<Break, 'side' | 'path'>[] };
export type Reply = { ok: true; value: Bout | number } | { ok: false; error: string };

declare const self: Worker;
// Listens before loading: a message that arrives with nobody listening is lost.
const loading = loadPhysics();
self.onmessage = async (e: MessageEvent<Job>) => {
  let r: Reply;
  try { r = { ok: true, value: work(await loading, e.data) }; } catch (err) { r = { ok: false, error: String(err) }; }
  self.postMessage(r);
};
function work(mj: Mujoco, j: Job): Bout | number {
  if (j.kind === 'weigh') { const a = new Arena(mj, j.design, { kind: 'none' }); try { return a.mass(); } finally { a.dispose(); } }
  const m = new Match(mj, ...j.fighters, j.seed);
  try { return { ...m.run(), breaks: m.arena.breaks.map(({ side, path }) => ({ side, path })) }; } finally { m.dispose(); }
}
