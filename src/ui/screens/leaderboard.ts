import { type MatchRecord, type RobotRecord, store } from '../../store/index.ts';
import { h } from '../dom.ts';
import { elo, record, resultText } from '../robot-info.ts';
import type { Screen } from '../screen.ts';
import { picture } from '../widgets.ts';

/** Recent results as sumo papers print them: white for a win, black for a loss. */
function stars(r: RobotRecord, matches: MatchRecord[]): HTMLElement {
  const last = matches.filter(m => m.ranked && m.sides.some(s => s.id === r.id)).slice(0, 8).reverse();
  if (!last.length) return h('span', { class: 'quiet' }, 'No fights yet');
  const won = last.map(m => (m.winner === null ? 'draw' : m.sides[m.winner].id === r.id ? 'win' : 'loss'));
  return h('span', { class: 'stars', role: 'img', 'aria-label': `Oldest to newest: ${won.join(', ')}` }, won.map(w => h('i', { class: w })));
}

export async function leaderboardScreen(): Promise<Screen> {
  const [robots, matches] = await Promise.all([store.robots(), store.matches(200)]);
  const list = robots.filter(r => r.brain || r.matches).sort((a, b) => b.elo - a.elo);
  const delta = (s: MatchRecord['sides'][0]) => { const d = Math.round(s.eloAfter) - Math.round(s.eloBefore); return `${d >= 0 ? '+' : '−'}${Math.abs(d)}`; };
  return {
    title: 'Leaderboard', nav: 'leaderboard',
    el: h('div', { class: 'page board' }, h('div', { class: 'page-head' }, h('h1', {}, 'Leaderboard')),
      list.length ? h('div', { class: 'scroll', tabindex: 0, role: 'region', 'aria-label': 'Rankings' }, h('table', { class: 'ranks' },
        h('thead', {}, h('tr', {}, ['Rank', 'Robot', 'Elo', 'Won-lost-drawn', 'Latest fights'].map(t => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, list.map((r, i) => h('tr', { class: r.owner === 'me' ? 'mine' : '', 'data-robot': r.id },
          h('td', { class: 'rank' }, i + 1),
          h('th', { scope: 'row' }, h('div', { class: 'who' }, picture(r), h('span', {}, r.name, h('small', {}, r.owner === 'me' ? 'Yours' : 'House')))),
          h('td', { class: 'elo' }, elo(r.elo)), h('td', { title: record(r) }, `${r.wins}-${r.losses}-${r.draws}`), h('td', {}, stars(r, matches)))))))
        : h('div', { class: 'empty' }, h('h2', {}, 'Nobody is ranked yet'), h('p', {}, 'Robots appear here once they have been trained.'), h('a', { class: 'btn main', href: '#/garage' }, 'Go to the garage')),
      h('h2', {}, 'Recent fights'),
      matches.length ? h('ul', { class: 'history' }, matches.slice(0, 25).map(m => {
        const names: [string, string] = [m.sides[0].name, m.sides[1].name];
        const side = (i: 0 | 1) => h('span', { class: m.winner === i ? 'won' : '' }, h('b', {}, names[i]), m.ranked ? h('small', {}, delta(m.sides[i])) : null);
        return h('li', {}, h('div', { class: 'pair' }, side(0), h('span', { class: 'vs' }, 'against'), side(1)), h('p', {}, resultText(m, names)),
          h('p', { class: 'quiet' }, m.ranked ? 'Ranked' : 'Friendly', ', ', h('time', { datetime: new Date(m.at).toISOString() }, new Date(m.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }))),
          m.replayable ? h('a', { class: 'btn', href: `#/replay/${m.id}`, 'aria-label': `Replay ${names[0]} against ${names[1]}` }, 'Replay') : h('span', {}));
      })) : h('p', { class: 'quiet' }, 'Fights you run in the arena are listed here.')),
  };
}
