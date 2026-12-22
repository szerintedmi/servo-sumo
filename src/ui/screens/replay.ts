import { Match } from '../../core/match.ts';
import { loadPhysics } from '../../core/physics.ts';
import { store } from '../../store/index.ts';
import { brainProblem } from '../../store/transfer.ts';
import { showBout } from '../bout.ts';
import { h } from '../dom.ts';
import type { Screen } from '../screen.ts';

const back = (cls = '') => h('a', { class: `btn ${cls}`, href: '#/leaderboard' }, 'Back to the leaderboard');

/** Shows a stored fight again. Reads only: nothing here can change a rating. */
export async function replayScreen([id]: string[]): Promise<Screen> {
  const [mj, found] = await Promise.all([loadPhysics(), store.replay(id)]);
  const cannot = (title: string, why: string): Screen => ({ title: 'Replay', nav: 'leaderboard', el: h('div', { class: 'page' }, h('div', { class: 'empty' }, h('h1', {}, title), h('p', {}, why), back('main'))) });
  if (!found) return cannot('No replay for this fight', 'Only the newest fights can be watched again. Its result is still on the leaderboard page.');
  const { match: rec, data } = found, names: [string, string] = [rec.sides[0].name, rec.sides[1].name];
  let match: Match;
  try {
    if (data.fighters.some(f => brainProblem(f.brain))) throw new Error('stored brains do not fit this version');
    match = new Match(mj, ...data.fighters, rec.seed, data.rules);
  } catch (e) {
    console.warn('Cannot replay', e);
    return cannot('This replay is too old', `${names[0]} and ${names[1]} fought in an older version of the game, which can no longer be shown. The result still counts.`);
  }
  const bout = showBout({ match, seed: rec.seed, result: rec, names, ids: [rec.sides[0].id, rec.sides[1].id], designs: [data.fighters[0].design, data.fighters[1].design], elos: [rec.sides[0].eloBefore, rec.sides[1].eloBefore], replay: true, panel: again => [h('div', { class: 'row' }, again, back())] });
  return { title: `Replay: ${names.join(' against ')}`, nav: 'leaderboard', el: h('div', { class: 'page arena' }, bout.el), dispose: () => bout.dispose() };
}
