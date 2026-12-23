import type { MatchRecord } from '../../store/index.ts';
import { connectAgent } from '../agent.ts';
import { brainTag } from '../brain.ts';
import { h, message } from '../dom.ts';
import { online, type RankedRobot } from '../online.ts';
import { elo, eloChange, record, resultText } from '../robot-info.ts';
import type { Screen } from '../screen.ts';
import { picture, wld } from '../widgets.ts';

/** Recent results as sumo papers print them: white for a win, black for a loss. */
function stars({ form }: RankedRobot): HTMLElement {
  if (!form.length) return h('span', { class: 'quiet' }, 'No fights yet');
  return h('span', { class: 'stars', role: 'img', 'aria-label': `Oldest to newest: ${form.join(', ')}` }, form.map(w => h('i', { class: w })));
}

/** The one ranking everyone shares. Every ranked fight in the arena ends up here. */
export async function leaderboardScreen(): Promise<Screen> {
  let board: RankedRobot[], fights: MatchRecord[];
  try { [board, fights] = await Promise.all([online.board(), online.fights()]); } catch (e) {
    return { title: 'Leaderboard', nav: 'leaderboard', el: h('div', { class: 'page' }, h('div', { class: 'empty' }, h('h1', {}, 'Leaderboard'), h('p', {}, message(e)), h('p', {}, 'Your garage and friendly fights work without it.'), h('a', { class: 'btn main', href: '#/garage' }, 'Go to the garage'))) };
  }
  return {
    title: 'Leaderboard', nav: 'leaderboard',
    el: h('div', { class: 'page board' }, h('div', { class: 'page-head' }, h('h1', {}, 'Leaderboard'), h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', onclick: () => void connectAgent() }, 'Connect an agent'), h('a', { class: 'btn main', href: '#/arena' }, 'Fight for a place'))),
      board.length ? [h('div', { class: 'scroll', tabindex: 0, role: 'region', 'aria-label': 'Rankings' }, h('table', { class: 'ranks' },
        h('thead', {}, h('tr', {}, ['Rank', 'Robot', 'Brain', 'Elo', 'Won-lost-drawn', 'Latest fights'].map(t => h('th', { scope: 'col' }, t)), h('td', {}))),
        h('tbody', {}, board.map(r => h('tr', { class: r.owner === 'me' ? 'mine' : '', 'data-robot': r.id },
          h('td', { class: 'rank' }, r.rank ?? [h('span', { 'aria-hidden': 'true' }, '–'), h('span', { class: 'sr' }, 'No rank yet')]),
          h('th', { scope: 'row' }, h('div', { class: 'who' }, picture(r), h('span', {}, r.name, h('small', {}, r.owner === 'me' ? 'Yours' : r.owner === 'house' ? 'House' : r.player)))),
          h('td', {}, brainTag(r.name, r.design, r.net)),
          h('td', {}, h('span', { class: 'elo' }, elo(r.elo)), ` ±${Math.round(r.margin)}`, r.settled ? null : h('small', { class: 'settling' }, `Settling, ${r.matches} ${r.matches === 1 ? 'fight' : 'fights'} so far`)), h('td', { title: record(r) }, wld(r)), h('td', {}, stars(r)),
          h('td', {}, r.owner === 'me' ? null : h('a', { class: 'btn small', href: `#/arena//${r.id}`, 'aria-label': `Friendly fight against ${r.name}` }, 'Friendly fight'))))))),
        h('p', { class: 'quiet' }, 'The server runs fights by itself until each Elo is reliable. ± is the typical error, and robots too close to tell apart share a rank. After new training a robot settles again, with a new record.')]
        : h('div', { class: 'empty' }, h('h2', {}, 'Nobody is ranked yet'), h('p', {}, 'Robots appear here with their first ranked fight.')),
      h('h2', {}, 'Recent fights'),
      fights.length ? h('ul', { class: 'history' }, fights.map(m => {
        const names: [string, string] = [m.sides[0].name, m.sides[1].name], side = (i: 0 | 1) => h('span', { class: m.winner === i ? 'won' : '' }, h('b', {}, names[i]), h('small', {}, eloChange(m.sides[i])));
        return h('li', {}, h('div', { class: 'pair' }, side(0), h('span', { class: 'vs' }, 'against'), side(1)), h('p', {}, resultText(m, names)),
          h('p', { class: 'quiet' }, h('time', { datetime: new Date(m.at).toISOString() }, new Date(m.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }))),
          m.replayable ? h('a', { class: 'btn', href: `#/replay/${m.id}`, 'aria-label': `Replay ${names[0]} against ${names[1]}` }, 'Replay') : h('span', {}));
      })) : h('p', { class: 'quiet' }, 'Nobody has fought yet.')),
  };
}
