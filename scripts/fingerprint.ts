import type { Brain } from '../src/core/policy.ts';
import { HOUSE } from '../src/core/house.ts';
import { Match } from '../src/core/match.ts';
import { loadPhysics } from '../src/core/physics.ts';

/** Every pair of trained house robots fights once. Same text from two engines means every joint ended in the same place, to the bit. */
export async function fingerprint(brains: Record<string, { brain?: Brain | null }>): Promise<string[]> {
  const mj = await loadPhysics(), field = HOUSE.flatMap(h => { const brain = brains[h.id]?.brain; return brain ? [{ id: h.id, design: h.design, brain }] : []; }), out: string[] = [];
  for (let i = 0; i < field.length; i++) for (let j = i + 1; j < field.length; j++) {
    const m = new Match(mj, field[i], field[j], 1000 * i + j), o = m.run();
    let hash = 0x811c9dc5;
    for (const b of new Uint8Array(Float64Array.from(m.arena.data.qpos as Float64Array).buffer)) hash = Math.imul(hash ^ b, 0x01000193) >>> 0;
    out.push(`${field[i].id}-${field[j].id} ${o.winner} ${o.reason} ${o.time.toFixed(2)} ${hash.toString(16)}`);
    m.dispose();
  }
  return out;
}
