import { HOUSE } from '../core/house.ts';
import { robotXml } from '../core/mjcf.ts';
import { adaptBrain } from '../core/policy.ts';
import type { RobotRecord } from './types.ts';
import { brainProblem } from './transfer.ts';

/** House designs come from code and brains from a generated file. Robots missing from the file count as untrained. */
export async function loadHouse(): Promise<RobotRecord[]> {
  let file: Record<string, { brain?: unknown }> = {};
  try {
    const r = await fetch(`${import.meta.env.BASE_URL}house-brains.json`, { cache: 'no-cache' });
    // The dev server answers missing files with the page itself, so check what came back.
    if (r.ok && r.headers.get('content-type')?.includes('json')) file = (await r.json())?.robots ?? {};
  } catch (e) { console.warn('Built-in robots have no training data.', e); }
  return HOUSE.map(h => {
    const b = file[h.id]?.brain;
    return {
      id: h.id, name: h.name, blurb: h.blurb, owner: 'house', design: h.design,
      brain: b && !brainProblem(b) ? adaptBrain(b as never, robotXml(h.design, 'a').motors, 1) : null,
      createdAt: 0, updatedAt: 0,
    };
  });
}
