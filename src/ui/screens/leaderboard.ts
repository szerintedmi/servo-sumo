import { type Matchups, toughest } from '../../core/matchups.ts';
import type { MatchRecord } from '../../store/index.ts';
import { brainTag } from '../brain.ts';
import { fill, h, message } from '../dom.ts';
import { icon, type IconName } from '../icons.ts';
import { online, type RankedRobot } from '../online.ts';
import { elo, record } from '../robot-info.ts';
import type { Screen } from '../screen.ts';
import { info, tip } from '../tip.ts';
import { fightList, picture, settling, wdlBar, wld } from '../widgets.ts';

const CIRCLES = 'White is a win, black a loss, half and half a draw. The newest is on the right.';
/** Recent results as sumo papers print them: white for a win, black for a loss. */
function stars({ form }: RankedRobot): HTMLElement {
  if (!form.length) return h('span', { class: 'quiet' }, 'No fights yet');
  return h('span', { class: 'stars', role: 'img', 'aria-label': `Oldest to newest: ${form.join(', ')}`, 'data-tip': `${CIRCLES} These: ${form.join(', ')}.` }, form.map(w => h('i', { class: w })));
}
const page = (r: Pick<RankedRobot, 'id'>) => `#/robot/${encodeURIComponent(r.id)}`;
const whose = (r: RankedRobot) => (r.owner === 'me' ? 'Yours' : r.owner === 'house' ? 'Built-in' : r.player);

function table(board: RankedRobot[], met: Matchups): HTMLElement {
  const head = (...kids: Parameters<typeof h>[2][]) => h('th', { scope: 'col' }, kids);
  return h('div', { class: 'scroll', tabindex: 0, role: 'region', 'aria-label': 'Rankings' }, h('table', { class: 'ranks' },
    h('thead', {}, h('tr', {}, head('Rank'), head('Robot'), head('Brain'),
      head('Elo ', info('About Elo', 'After its first ranked fight, a robot goes on fighting by itself until its Elo is reliable and its rank can be calculated. ± is the typical error. Robots too close to tell apart share a rank, even if one won more of their fights against each other: every opponent counts. Neighbours that are this close go on fighting each other for a while. New training starts this again.')),
      head('Record (W–L–D)'), head('Latest ', info('About the circles', CIRCLES)), head('Toughest rival ', info('About toughest rivals', 'The opponent that has taken the most points from it. A loss counts as one point, a draw as half.')), h('td', {}))),
    h('tbody', {}, board.map(r => {
      const worst = toughest(met, r.id), rival = worst && board.find(x => x.id === worst.id);
      return h('tr', { class: r.owner === 'me' ? 'mine' : '', 'data-robot': r.id },
        h('td', { class: 'rank' }, r.rank ?? [h('span', { 'aria-hidden': 'true' }, '–'), h('span', { class: 'sr' }, 'No rank yet')]),
        h('th', { scope: 'row' }, h('a', { class: 'who', href: page(r) }, picture(r), h('span', {}, h('b', {}, r.name), h('small', {}, whose(r))))),
        h('td', {}, brainTag(r.name, r.design, r.net)),
        h('td', {}, h('span', { class: 'elo' }, elo(r.elo)), ` ±${Math.round(r.margin)}`, r.settled ? null : settling(r)), h('td', { title: record(r) }, wld(r)), h('td', {}, stars(r)),
        h('td', {}, worst ? h('a', { class: 'who small', href: page(worst), ...tip(`${r.name} against ${worst.name}: ${record({ wins: worst.won, losses: worst.lost, draws: worst.drawn })}`) }, rival ? picture(rival) : null, h('span', {}, worst.name)) : null),
        h('td', {}, r.owner === 'me' ? null : h('a', { class: 'btn small', href: `#/arena//${encodeURIComponent(r.id)}`, 'aria-label': `Friendly fight against ${r.name}`, ...tip('Friendly fight') }, icon('fight'))));
    }))));
}

/** Colours for the share of points won, from hardly any to nearly all. */
const SHADES = [[.2, 'l2', 'Loses'], [.4, 'l1', 'Mostly loses'], [.6, 'even', 'Even'], [.8, 'w1', 'Mostly wins'], [Infinity, 'w2', 'Wins']] as const;
/** Everyone against everyone. A row reads: how this robot does against the one on top. The arrow keys move around in it, and the chosen result stays below. */
function grid(board: RankedRobot[], met: Matchups): HTMLElement {
  const said = h('div', { class: 'matchup' }, h('p', { class: 'quiet' }, 'Choose a square to see how two robots did against each other.'));
  const who = (r: RankedRobot, tabindex?: number) => h('a', { class: 'who small', href: page(r), tabindex }, picture(r), h('span', {}, r.name));
  /** What can have the focus, by row: the robot's link, then its squares. None where it would meet itself. */
  const spots: (HTMLElement | null)[][] = [];
  let stop: HTMLElement | null = null, chosen: HTMLElement | null = null;
  const body = h('tbody', {}, board.map(a => {
    const link = who(a, -1), row: (HTMLElement | null)[] = [link];
    spots.push(row);
    return h('tr', { class: a.owner === 'me' ? 'mine' : '' }, h('th', { scope: 'row' }, link), board.map(b => {
      if (a === b) { row.push(null); return h('td', { class: 'self' }); }
      const m = met.get(a.id)?.get(b.id), share = m && (m.won + m.drawn / 2) / (m.won + m.drawn + m.lost), result = m ? record({ wins: m.won, losses: m.lost, draws: m.drawn }) : 'Not met yet', text = `${a.name} against ${b.name}: ${result}`;
      const choose = () => {
        if (chosen === cell) return;
        chosen?.parentElement!.removeAttribute('aria-selected'); chosen = cell; cell.parentElement!.setAttribute('aria-selected', 'true');
        fill(said, who(a), h('div', {}, m ? wdlBar(m.won, m.lost, m.drawn) : null, h('p', {}, h('b', {}, a.name), `: ${result}`)), who(b));
      };
      // Not every browser gives a clicked button the focus.
      const cell = h('button', { type: 'button', tabindex: -1, class: `cell ${share === undefined ? '' : SHADES.find(([to]) => share <= to)![1]}`, 'data-tip': text, 'aria-label': text, onclick: choose, onfocus: choose });
      row.push(cell);
      return h('td', {}, cell);
    }));
  }));
  const move = (to: HTMLElement) => { if (stop) stop.tabIndex = -1; stop = to; to.tabIndex = 0; };
  move(spots[0][0]!);
  body.addEventListener('focusin', e => { if (spots.some(r => r.includes(e.target as HTMLElement))) move(e.target as HTMLElement); });
  body.addEventListener('keydown', e => {
    const by = ({ ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] } as Record<string, [number, number]>)[e.key];
    if (!by || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    let y = spots.findIndex(r => r.includes(e.target as HTMLElement)), x = spots[y]?.indexOf(e.target as HTMLElement) ?? -1;
    if (x < 0) return;
    do { y += by[0]; x += by[1]; } while (spots[y]?.[x] === null);
    const to = spots[y]?.[x];
    // At the edge the page scrolls as usual.
    if (to) { e.preventDefault(); to.focus(); }
  });
  return h('div', {}, h('ul', { class: 'legend' }, SHADES.map(([, c, label]) => h('li', {}, h('i', { class: `cell ${c}` }), label)), h('li', {}, h('i', { class: 'cell' }), 'Not met yet')),
    h('div', { class: 'scroll', role: 'region', 'aria-label': 'Everyone against everyone' }, h('table', { class: 'grid', role: 'grid', 'aria-label': 'Matchups' },
      h('thead', {}, h('tr', {}, h('td', {}), board.map(r => h('th', { scope: 'col' }, h('span', {}, r.name))))), body)), said);
}

/** The one ranking everyone shares. Every ranked fight in the arena ends up here. */
export async function leaderboardScreen([view]: string[]): Promise<Screen> {
  let board: RankedRobot[], fights: MatchRecord[], met: Matchups;
  try { [board, fights, met] = await Promise.all([online.board(), online.fights(), online.matchups()]); } catch (e) {
    return { title: 'Leaderboard', nav: 'leaderboard', el: h('div', { class: 'page' }, h('div', { class: 'empty' }, h('h1', {}, 'Leaderboard'), h('p', {}, message(e)), h('p', {}, 'Your garage and friendly fights work without it.'), h('a', { class: 'btn main', href: '#/garage' }, 'Go to the garage'))) };
  }
  const all = view === 'grid', tab = (href: string, label: string, sign: IconName, on: boolean) => h('a', { href, 'aria-current': on ? 'page' : null }, icon(sign), label);
  return {
    title: all ? 'Matchups' : 'Leaderboard', nav: 'leaderboard',
    el: h('div', { class: 'page board' }, h('div', { class: 'page-head' }, h('h1', {}, 'Leaderboard'),
      h('nav', { class: 'views', 'aria-label': 'Views' }, tab('#/leaderboard', 'Ranking', 'list', !all), tab('#/leaderboard/grid', 'Matchups', 'grid', all)),
      board.some(r => r.owner === 'me') ? null : h('a', { class: 'btn main', href: '#/arena' }, icon('fight'), 'Fight for a place')),
      !board.length ? h('div', { class: 'empty' }, h('h2', {}, 'Nobody is ranked yet'), h('p', {}, 'Robots appear here with their first ranked fight.')) : all ? grid(board, met) : table(board, met),
      all ? null : [h('h2', {}, 'Recent fights'), fights.length ? fightList(fights) : h('p', { class: 'quiet' }, 'Nobody has fought yet.')]),
  };
}
