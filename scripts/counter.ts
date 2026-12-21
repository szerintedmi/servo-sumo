/** Can a robot be beaten on purpose? Trains challengers against one target only.
 *   node scripts/counter.ts --target dozer --gens 14 */
import { Arena } from '../src/core/arena.ts';
import { type Design, designStats, type PartNode, validateDesign } from '../src/core/design.ts';
import { HOUSE } from '../src/core/house.ts';
import { type Fighter, Match } from '../src/core/match.ts';
import { loadPhysics } from '../src/core/physics.ts';
import { newBrain } from '../src/core/policy.ts';
import { DEFAULT_COACHING, type Drill, Trainer } from '../src/core/training.ts';
import { nodePool } from './node-pool.ts';
import { args, brainFor, load, rulesFrom } from './lib.ts';
const a = args(), target = a.target ?? 'dozer', gens = +(a.gens ?? 14), mj = await loadPhysics(), file = load(a.in ?? 'public/house-brains.json'), rules = rulesFrom(a);
const p = (type: PartNode['type'], size: PartNode['size']): PartNode => ({ type, size }), core = (size: PartNode['size'], slots: PartNode['slots']): Design => ({ root: { type: 'core', size, slots } });
const all = (n: PartNode) => ({ fl: n, fr: n, bl: n, br: n });
const NEW: Record<string, Design> = {
  'new:grippy4x4': core('s', { ...all(p('wheel', 'm')), front: p('wedge', 'm'), top: p('weight', 's') }),
  'new:heavycrab': core('m', { ...all(p('leg', 'm')), front: p('wedge', 'm'), top: p('weight', 'l') }),
  'new:legflip': core('m', { ...all(p('leg', 'm')), front: p('flipper', 'l'), top: p('weight', 'l') }),
};
const foe: Fighter = { design: HOUSE.find(h => h.id === target)!.design, brain: await brainFor(file, target) };
const todo = [...await Promise.all(HOUSE.filter(h => h.id !== target && (!a.only || a.only.split(',').includes(h.id))).map(async h => ({ id: h.id, design: h.design, brain: await brainFor(file, h.id), fresh: false }))),
  ...Object.entries(NEW).map(([id, design]) => { const w = new Arena(mj, design, { kind: 'none' }), brain = newBrain(w.motors[0], 1); w.dispose(); return { id, design, brain, fresh: true }; })];
const rate = (f: Fighter) => { const m = new Match(mj, f, foe, 1, rules); let s = 0; for (let i = 0; i < 40; i++) { m.reset(900 + i); const o = m.run(); s += o.winner === null ? .5 : 1 - o.winner; } m.dispose(); return `${Math.round(s / .4)}%`; };
await Promise.all(Array.from({ length: +(a.lanes ?? 12) }, async () => {
  const pool = nodePool(1);
  for (let t = todo.shift(); t; t = todo.shift()) {
    const before = rate(t); let brain = t.brain;
    for (const [drill, g] of [...(t.fresh ? [['move', 14], ['push', 4]] : []), ['spar', gens]] as [Drill, number][]) {
      await pool.setJob({ design: t.design, motorIds: brain.motors, drill, coaching: DEFAULT_COACHING, sparring: [foe], rules });
      const tr = new Trainer(pool, brain, 9, { pairs: 20, episodes: 3, lr: .04 }); for (let i = 0; i < g; i++) await tr.step(); brain = tr.brain();
    }
    console.log(t.id.padEnd(14), `${designStats(t.design).cost}pt`, 'vs', target, before, '->', rate({ design: t.design, brain }), validateDesign(t.design, rules).join(' '));
  }
  pool.dispose();
}));
