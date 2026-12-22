import { Arena, type Outcome } from '../src/core/arena.ts';
import type { Design } from '../src/core/design.ts';
import { type Fighter, Match } from '../src/core/match.ts';
import { loadPhysics, type Mujoco } from '../src/core/physics.ts';

export type Job = { kind: 'fight'; fighters: [Fighter, Fighter]; seed: number } | { kind: 'weigh'; design: Design };
export type Reply = { ok: true; value: Outcome | number } | { ok: false; error: string };

declare const self: Worker;
// Listens before loading: a message that arrives with nobody listening is lost.
const loading = loadPhysics();
self.onmessage = async (e: MessageEvent<Job>) => {
  let r: Reply;
  try { r = { ok: true, value: work(await loading, e.data) }; } catch (err) { r = { ok: false, error: String(err) }; }
  self.postMessage(r);
};
function work(mj: Mujoco, j: Job): Outcome | number {
  if (j.kind === 'weigh') { const a = new Arena(mj, j.design, { kind: 'none' }); try { return a.mass(); } finally { a.dispose(); } }
  const m = new Match(mj, ...j.fighters, j.seed);
  try { return m.run(); } finally { m.dispose(); }
}
