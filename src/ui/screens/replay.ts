import { Match } from '../../core/match.ts';
import { loadPhysics } from '../../core/physics.ts';
import { brainProblem } from '../../store/transfer.ts';
import { showBout } from '../bout.ts';
import { h } from '../dom.ts';
import { online } from '../online.ts';
import { paintKey } from '../robot-info.ts';
import type { Screen } from '../screen.ts';

const back = (cls = '') => h('a', { class: `btn ${cls}`, href: '#/leaderboard' }, 'Back to the leaderboard');

/** Shows a stored fight again. Reads only: nothing here can change a rating. */
export async function replayScreen([id]: string[]): Promise<Screen> {
  const [mj, { match: rec, data }, mine] = await Promise.all([loadPhysics(), online.fight(id), online.mine().catch(() => [])]), key = (id: string) => paintKey(mine.find(r => r.id === id) ?? { id }), names: [string, string] = [rec.sides[0].name, rec.sides[1].name];
  const cannot = (): Screen => ({ title: 'Replay', nav: 'leaderboard', el: h('div', { class: 'page' }, h('div', { class: 'empty' }, h('h1', {}, 'This fight can no longer be shown'), h('p', {}, `${names[0]} and ${names[1]} fought in an older version of the game, or one of them has been deleted. The result still counts.`), back('main'))) });
  if (!data) return cannot();
  let match: Match;
  try {
    if (data.fighters.some(f => brainProblem(f.brain))) throw new Error('stored brains do not fit this version');
    match = new Match(mj, ...data.fighters, rec.seed, data.rules);
  } catch (e) {
    console.warn('Cannot replay', e);
    return cannot();
  }
  const bout = showBout({ match, seed: rec.seed, result: rec, names, ids: [key(rec.sides[0].id), key(rec.sides[1].id)], designs: [data.fighters[0].design, data.fighters[1].design], elos: [rec.sides[0].eloBefore, rec.sides[1].eloBefore], replay: true, panel: again => [h('div', { class: 'row' }, again, back())] });
  return { title: `Replay: ${names.join(' against ')}`, nav: 'leaderboard', el: h('div', { class: 'page arena' }, bout.el), dispose: () => bout.dispose() };
}
