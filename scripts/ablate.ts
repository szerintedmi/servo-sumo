/** Which part makes a robot win? Swaps parts that have no motor, keeps the brain, and fights the house field.
 *   bun scripts/ablate.ts --robot dozer */
import { type Design, designStats, setNode } from '../src/core/design.ts';
import { HOUSE } from '../src/core/house.ts';
import { Match } from '../src/core/match.ts';
import { loadPhysics } from '../src/core/physics.ts';
import { args, brainFor, load, rulesFrom } from './lib.ts';
const a = args(), id = a.robot ?? 'dozer', mj = await loadPhysics(), file = load(a.in ?? 'public/house-brains.json'), rules = rulesFrom(a), n = +(a.n ?? 16);
const base = HOUSE.find(h => h.id === id)!.design, brain = await brainFor(file, id);
const field = await Promise.all(HOUSE.filter(h => h.id !== id).map(async h => ({ id: h.id, design: h.design, brain: await brainFor(file, h.id) })));
const variants: [string, Design][] = [['as built', base], ['no front', setNode(base, 'front', null)], ['wedge s', setNode(base, 'front', { type: 'wedge', size: 's' })], ['wedge m', setNode(base, 'front', { type: 'wedge', size: 'm' })],
  ['armour m', setNode(base, 'front', { type: 'armour', size: 'm' })], ['no top', setNode(base, 'top', null)], ['top armour l', setNode(base, 'top', { type: 'armour', size: 'l' })]];
for (const [name, design] of variants) {
  const wins = field.map(f => {
    const m = new Match(mj, { design, brain }, f, 1, rules); let s = 0;
    for (let i = 0; i < n; i++) { m.reset(500 + i); const o = m.run(); s += o.winner === null ? .5 : 1 - o.winner; }
    m.dispose(); return s / n;
  });
  console.log(name.padEnd(13), `${designStats(design).cost}pt`, `${Math.round(100 * wins.reduce((p, c) => p + c, 0) / wins.length)}%`, field.map((f, i) => `${f.id.slice(0, 5)} ${Math.round(100 * wins[i])}`).join('  '));
}
