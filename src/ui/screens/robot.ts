import type { Rival } from '../../core/matchups.ts';
import { type MatchRecord, type RobotRecord, store } from '../../store/index.ts';
import { fill, h, message, toast } from '../dom.ts';
import { icon } from '../icons.ts';
import { online, type Profile, type RankedRobot } from '../online.ts';
import { PAINT, paintKey, paintOf, record } from '../robot-info.ts';
import type { Screen } from '../screen.ts';
import { banner, fightList, picture, wdlBar, wld } from '../widgets.ts';

/** How often a page about a robot whose rank is still being calculated looks for news. */
const LIVE_MS = 5000;

/** One robot on the leaderboard: how it does against everyone it met, and its latest fights. Anyone can open it. */
export async function robotScreen([id]: string[]): Promise<Screen> {
  let now!: Profile, me!: RankedRobot, fights!: MatchRecord[], shown = '', closed = false, timer = 0;
  async function load() { [now, fights] = await Promise.all([online.profile(id), online.fights(id)]); me = now.robot; }
  await load();
  /** Robots from the command line can be the player's without being in the garage. Only from there can one be sent into a ranked fight. */
  let here = me.owner === 'me' && !!me.source && !!await store.robot(me.source);
  async function adopt() {
    try {
      // As the same robot, so it keeps its place.
      await store.create({ id: me.source!, name: me.name, ...await online.fighter(me.id) });
      here = true; toast(`${me.name} is in your garage.`);
    } catch (e) { toast(`Could not add it. ${message(e)}`, true); }
    if (!closed) { shown = ''; draw(); }
  }
  const card = h('div', {}), rivals = h('section', {}), past = h('section', {});

  function row(foe: Profile['rivals'][number]): HTMLElement {
    const sum = { wins: foe.won, losses: foe.lost, draws: foe.drawn };
    return h('li', {}, h('a', { href: `#/robot/${encodeURIComponent(foe.id)}` }, picture(foe), h('b', {}, foe.name), wdlBar(foe.won, foe.lost, foe.drawn), h('span', { class: 'sr' }, record(sum)), h('span', { class: 'sum', 'aria-hidden': 'true' }, wld(sum))));
  }
  function draw() {
    const news = JSON.stringify([now, fights.map(f => f.id)]);
    // An open menu would close, so that waits for the next news.
    if (news === shown || card.querySelector('.menu:popover-open')) return;
    shown = news;
    // Redrawing would drop keyboard focus, so put it back on the same link.
    const at = el.contains(document.activeElement) ? document.activeElement!.getAttribute('href') : null;
    const link = (href: string, label: string, sign: Parameters<typeof icon>[0], cls = '') => h('a', { class: `btn ${cls}`, href }, icon(sign), label);
    fill(card, banner({ ...me, brain: null, createdAt: 0, updatedAt: 0 } as RobotRecord, { level: 'h1', paint: PAINT[paintOf(paintKey(me))], by: me.owner === 'house' ? 'Built-in robot' : me.owner === 'me' ? 'Your robot' : `By ${me.player ?? 'someone'}`, rated: me, 
      rank: me.rank ? `${me.rank} of ${now.of}` : `About ${now.place} of ${now.of}`, note: me.owner === 'me' && me.source && !here ? 'It was made outside your garage. Add it to train it here and send it into ranked fights.' : null,
      body: [h('div', { class: 'row' }, here ? [link(`#/arena/${encodeURIComponent(me.source!)}`, 'Fight', 'fight', 'main'), link(`#/train/${encodeURIComponent(me.source!)}`, 'Train', 'train')]
      : [me.owner === 'me' && me.source ? h('button', { type: 'button', class: 'btn main', onclick: () => void adopt() }, icon('plus'), 'Add to your garage') : null, link(`#/arena//${encodeURIComponent(me.id)}`, 'Friendly fight', 'fight', me.owner === 'me' ? '' : 'main'), me.owner === 'house' ? link(`#/garage/new/${me.id}`, 'Copy design', 'plus') : null])] }));
    // Whoever takes the most points comes first: a loss is one, a draw half.
    const list = [...now.rivals], cost = (r: Rival) => r.lost + r.drawn / 2, share = (r: Rival) => cost(r) / (r.won + r.drawn + r.lost);
    list.sort((a, b) => share(b) - share(a) || cost(b) - cost(a));
    const group = (title: string, rs: Profile['rivals']) => (rs.length ? [h('h3', {}, title), h('ul', { class: 'rivals' }, rs.map(row))] : null);
    fill(rivals, h('div', { class: 'page-head' }, h('h2', {}, 'Head-to-head results'), h('ul', { class: 'legend' }, ([['won', 'Won'], ['lost', 'Lost'], ['drawn', 'Drawn']] as const).map(([c, l]) => h('li', {}, h('i', { class: `cell ${c}` }), l)))),
      list.length ? [group('Struggles against', list.filter(r => share(r) > .5)), group('Even', list.filter(r => share(r) === .5)), group('Beats', list.filter(r => share(r) < .5))] : h('p', { class: 'quiet' }, 'No fights yet.'));
    fill(past, h('h2', {}, 'Latest fights'), fights.length ? fightList(fights.slice(0, 10)) : h('p', { class: 'quiet' }, 'No fights yet.'));
    if (at) [...el.querySelectorAll('a')].find(a => a.getAttribute('href') === at)?.focus({ preventScroll: true });
  }
  const el = h('div', { class: 'page robot' }, h('div', { class: 'profile' }, card, rivals), past);
  /** While the server still runs its fights, they come in as they happen. */
  function wait() {
    if (closed || me.settled) return;
    timer = window.setTimeout(async () => {
      if (!document.hidden) try { await load(); if (!closed) draw(); } catch (e) { console.warn('No news.', e); }
      wait();
    }, LIVE_MS);
  }
  draw(); wait();
  return { title: me.name, nav: 'leaderboard', el, dispose() { closed = true; clearTimeout(timer); } };
}
