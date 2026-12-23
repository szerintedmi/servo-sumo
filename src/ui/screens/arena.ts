import type { Outcome } from '../../core/arena.ts';
import { trained } from '../../core/brains.ts';
import type { Design } from '../../core/design.ts';
import { type Fighter, Match } from '../../core/match.ts';
import { loadPhysics } from '../../core/physics.ts';
import { RULES } from '../../core/rules.ts';
import { type MatchRecord, type RobotRecord, store } from '../../store/index.ts';
import { needPlayer } from '../account.ts';
import { showBout } from '../bout.ts';
import { fill, h, message, segmented, toast } from '../dom.ts';
import { online, type OnlineRobot, type Standings, standings } from '../online.ts';
import { elo, eloChange, fighter, newSeed, paintPair, problems, rules } from '../robot-info.ts';
import type { Screen } from '../screen.ts';
import { icon } from '../icons.ts';
import { info } from '../tip.ts';
import { banner, missing, pickRobot, robotHeader, unusable } from '../widgets.ts';

export async function arenaScreen([mineId, foeId]: string[]): Promise<Screen> {
  const mj = await loadPhysics();
  let all: RobotRecord[] = [], ranks: Standings | null = null, me: RobotRecord | null = null, mode: 'ranked' | 'friendly' = foeId ? 'friendly' : 'ranked', choice = foeId ?? '';
  const root = h('div', { class: 'page arena' });
  /** An opponent from an address that is too far down the leaderboard to be listed. */
  let guest: OnlineRobot | null = null;
  let closed = false, busy = false, endFight = () => {};

  const legal = (r: RobotRecord) => !problems(mj, r.design).length;
  const canRank = (r: RobotRecord) => trained(r.brain) && legal(r);
  /** Whom a friendly can be against: any robot here, and those of other players on the leaderboard. */
  const foes = () => all.filter(r => r.id !== me?.id && legal(r));
  /** Another player's robot. Its brain is only fetched for a fight. */
  const visitor = (r: OnlineRobot): RobotRecord => ({ id: r.id, name: r.name, owner: 'other', design: r.design, brain: null, createdAt: 0, updatedAt: 0 });
  async function reload() {
    const [here, r] = await Promise.all([store.robots(), standings()]);
    ranks = r;
    // Robots made outside the garage are not here to be sent into a fight, but can be met like anyone else's.
    const away = (x: OnlineRobot) => x.owner === 'other' || (x.owner === 'me' && !here.some(r => r.id === x.source));
    if (foeId && !guest && !here.some(x => x.id === foeId) && !r?.board.some(x => x.id === foeId && away(x))) guest = (await online.profile(foeId)).robot;
    all = [...here, ...[...r?.board ?? [], ...(guest && !r?.board.some(x => x.id === guest!.id) ? [guest] : [])].filter(away).map(visitor)];
    // Never another robot than the one asked for.
    if (mineId && !me) { const asked = here.find(x => x.id === mineId && x.owner === 'me'); if (!asked) throw missing(); if (asked.unusable) throw unusable(); }
    const own = all.filter(r => r.owner === 'me' && !r.unusable);
    me = own.find(r => r.id === (me?.id ?? mineId)) ?? own.find(canRank) ?? own.find(legal) ?? own[0] ?? null;
  }
  const rated = (r: RobotRecord) => (r.owner === 'other' ? ranks?.board.find(x => x.id === r.id) ?? (guest?.id === r.id ? guest : undefined) : ranks?.of(r));

  // ---- choosing
  function lobby() {
    if (closed) return;
    const own = all.filter(r => r.owner === 'me' && !r.unusable);
    if (!own.length) {
      fill(root, h('div', { class: 'page-head' }, h('h1', {}, 'Arena')), h('div', { class: 'empty' }, h('h2', {}, 'You need a robot to fight'), h('p', {}, 'Start from a starter design or build your own, then come back.'), h('a', { class: 'btn main', href: '#/garage' }, 'Go to the garage')));
      return;
    }
    const list = foes(), foe = mode === 'ranked' ? null : list.find(r => r.id === choice) ?? list[0] ?? null;
    if (foe) choice = foe.id;
    const paints = me && foe ? paintPair(me.id, foe.id) : [undefined, undefined], bad = me ? problems(mj, me.design) : [];
    const stopper = !me ? 'Choose your robot.' : bad.length ? `${me.name} is not allowed in the ring: ${bad[0]}` : mode === 'friendly' ? (foe ? null : 'There is no opponent yet.')
      : !trained(me.brain) ? me.outdated ? `The training of ${me.name} is from an older version of the game. Train it again for ranked fights.` : `${me.name} needs training before a ranked fight.`
      : !ranks ? 'The leaderboard cannot be reached, so there are no ranked fights right now. Friendly fights still work.' : null;
    const note = (id: string) => { const r = all.find(x => x.id === id)!, x = rated(r); return x ? elo(x.elo) : trained(r.brain) || r.owner === 'other' ? 'Unranked' : 'Untrained'; };
    const swap = (label: string, name: string, groups: Parameters<typeof pickRobot>[1], now: string, then: (id: string) => void) => h('button', { type: 'button', class: 'btn small', 'data-swap': name, onclick: async () => {
      const id = await pickRobot(label, groups.map(g => ({ ...g, note })), now);
      if (id && !closed) { then(id); lobby(); }
    } }, icon('repeat'), label);
    const mineBtn = own.length > 1 ? swap('Change robot', 'mine', [{ label: 'Your robots', robots: own }], me?.id ?? '', id => { me = own.find(r => r.id === id)!; }) : null;
    const by = (label: string, o: RobotRecord['owner']) => ({ label, robots: list.filter(r => r.owner === o) });
    const foeBtn = list.length > 1 ? swap('Change opponent', 'foe', [by('Built-in robots', 'house'), by('Your robots', 'me'), by('On the leaderboard', 'other')], choice, id => { choice = id; }) : null;
    const focus = (document.activeElement as HTMLElement | null)?.dataset.swap, wasMode = document.activeElement instanceof HTMLInputElement && root.contains(document.activeElement);
    const kinds = segmented('Kind of fight', [{ value: 'ranked', label: 'Ranked' }, { value: 'friendly', label: 'Friendly' }], mode, v => { mode = v; lobby(); }, 'hide-legend');
    fill(root, me ? robotHeader(me, 'arena', { built: !bad.length, trained: trained(me.brain) }, kinds).el : h('div', { class: 'page-head' }, h('h1', {}, 'Arena'), kinds),
      h('div', { class: 'faceoff' },
        h('div', { class: 'corner' }, me ? banner(me, { paint: paints[0], level: 'h2', rated: rated(me) }) : null, mineBtn),
        h('div', { class: 'middle' }, h('p', { class: 'versus' }, 'vs'),
          me && stopper && (bad.length || !trained(me.brain)) ? h('a', { class: 'btn main big', href: `#/${bad.length ? 'build' : 'train'}/${encodeURIComponent(me.id)}` }, icon(bad.length ? 'build' : 'train'), bad.length ? 'Fix it first' : 'Train it first') : null,
          h('button', { type: 'button', class: `btn big ${stopper ? '' : 'main'}`, disabled: !!stopper || busy, onclick: () => void start(foe) }, icon('fight'), busy ? 'Finding an opponent…' : 'Start the fight'),
          stopper ? h('p', { class: 'note', role: 'status' }, stopper) : mode === 'friendly' ? h('p', { class: 'quiet' }, 'Friendly fights don\'t affect your rating.') : null),
        mode === 'ranked' ? h('div', { class: 'corner' }, h('div', { class: 'unknown' }, h('p', { class: 'versus', 'aria-hidden': 'true' }, '?'), h('h2', {}, 'An opponent with a similar rating'), info('How opponents are picked', 'The server picks from all players and the built-in robots, so nobody can choose easy wins.')))
          : h('div', { class: 'corner' }, foe ? banner(foe, { paint: paints[1], level: 'h2', rated: rated(foe) }) : null, foeBtn)),
      mode === 'ranked' && me ? ladder(rated(me)) : null,
      h('ul', { class: 'rules' }, rules().map(([sign, text]) => h('li', {}, icon(sign), text))));
    if (focus) root.querySelector<HTMLElement>(`[data-swap="${focus}"]`)?.focus(); else if (wasMode) root.querySelector<HTMLElement>(`input[value="${mode}"]`)?.focus();
  }
  /** From the first ranked fight to a place: what the player does, and what then happens by itself. */
  function ladder(o: OnlineRobot | undefined) {
    const at = !o?.active ? 0 : o.settled ? 2 : 1, step = (i: number, sign: Parameters<typeof icon>[0], title: string, text: string, extra: Node | null = null) => h('li', { class: i < at ? 'done' : i === at ? 'on' : '', 'aria-current': i === at ? 'step' : null }, icon(i < at ? 'check' : sign), h('b', {}, title), h('span', {}, text), extra);
    return h('ol', { class: 'ladder', 'aria-label': 'How a robot gets its rank' },
      step(0, 'fight', 'You start one fight', 'It joins the leaderboard'),
      step(1, 'repeat', 'It fights on by itself', at === 1 ? `${o!.matches} fights so far` : 'About 350 fights, no need to wait', at === 1 ? h('div', { class: 'bar' }, h('i', { style: `width:${Math.max(3, o!.progress * 100)}%` })) : null),
      step(2, 'trophy', 'Rank established', at === 2 ? `Elo ${elo(o!.elo)}` : 'Until you train it again', o?.active ? h('a', { href: `#/robot/${encodeURIComponent(o.id)}` }, 'See its results') : null));
  }

  // ---- fighting
  /** Runs one fight at a time and says what went wrong. */
  async function start(foe: RobotRecord | null) {
    if (!me || busy) return;
    busy = true;
    // Nothing may change under a fight that is on its way.
    root.inert = true;
    try {
      if (mode === 'ranked') {
        const player = await needPlayer();
        if (!player || closed) return;
        if (!root.querySelector('.bout')) lobby();
        await ranked(me, player);
      } else if (foe) await friendly(me, foe);
    } catch (e) { if (!closed) toast(`The fight could not start. ${message(e)}`, true); }
    finally { busy = root.inert = false; if (!closed && !root.querySelector('.bout')) lobby(); }
  }
  /** The server decides and stores the fight first, then this shows it. Leaving can't dodge a loss. */
  async function ranked(a: RobotRecord, player: string) {
    // It may have learned something elsewhere since this page opened.
    const now = await store.robot(a.id);
    if (closed) return;
    if (!now) throw missing();
    a = now;
    const { match: rec, data } = await online.challenge(a, player);
    if (closed) return;
    if (!data) throw new Error('It was fought, but cannot be shown.');
    show(new Match(mj, ...data.fighters, rec.seed, data.rules), rec, a, null, [data.fighters[0].design, data.fighters[1].design], rec.sides);
  }
  async function friendly(a: RobotRecord, b: RobotRecord) {
    const fighters: [Fighter, Fighter] = [fighter(a), b.owner === 'other' ? await online.fighter(b.id) : fighter(b)], seed = newSeed();
    if (closed) return;
    const match = new Match(mj, ...fighters, seed, { ...RULES });
    let o: Outcome;
    try { o = match.run(); match.reset(seed); } catch (e) { match.dispose(); throw e; }
    show(match, { ...o, seed }, a, b, [fighters[0].design, fighters[1].design]);
  }

  function show(match: Match, result: Outcome & { seed: number }, a: RobotRecord, b: RobotRecord | null, designs: [Design, Design], sides?: MatchRecord['sides']) {
    endFight();
    const names: [string, string] = sides ? [sides[0].name, sides[1].name] : [a.name, b!.name], ids: [string, string] = sides ? [a.id, sides[1].id] : [a.id, b!.id], paints = paintPair(...ids);
    const change = (i: 0 | 1) => h('div', { style: `--paint:${paints[i]}` }, h('dt', {}, names[i]), h('dd', {}, elo(sides![i].eloAfter), h('small', {}, eloChange(sides![i]))));
    const first = !!sides && !ranks?.of(a)?.active;
    // By the next fight it is on the leaderboard.
    if (sides) void standings().then(r => { if (r) ranks = r; });
    const bout = showBout({
      match, seed: result.seed, result, names, ids, designs, elos: sides && [sides[0].eloBefore, sides[1].eloBefore], replay: false,
      panel: again => {
        // One button stands out. After the first ranked fight that is the robot's page, where the rest of its fights come in.
        const results = sides ? h('a', { class: `btn ${first ? 'main' : ''}`, href: `#/robot/${encodeURIComponent(sides[0].id)}` }, icon('trophy'), first ? 'Track ranking' : 'See its results') : null;
        return [sides ? h('dl', { class: 'elo-change', 'aria-label': 'New Elo' }, change(0), change(1)) : null,
          first ? h('p', { class: 'onboard' }, icon('repeat'), h('span', {}, h('b', {}, `${a.name} is on the leaderboard!`), ' This Elo is a first guess. It now fights on by itself until its rank is established.')) : null,
          // A refused fight leaves this one on the page.
          h('div', { class: 'row' }, first ? results : null, h('button', { type: 'button', class: `btn ${first ? '' : 'main'}`, onclick: () => void start(b) }, icon('fight'), 'Fight again'), again,
            h('a', { class: 'btn', href: `#/train/${encodeURIComponent(a.id)}`, 'aria-label': `Train ${a.name}` }, icon('train'), 'Train'), first ? null : results,
            h('button', { type: 'button', class: 'btn', onclick: () => void leave() }, 'Back to arena'))];
      },
    });
    async function leave() {
      if (busy) return;
      busy = true;
      endFight();
      fill(root, h('p', { class: 'loading' }, 'Sweeping the ring…'));
      try { await reload(); } catch (e) { toast(message(e), true); } finally { busy = false; }
      lobby();
    }
    endFight = () => { endFight = () => {}; bout.dispose(); };
    fill(root, bout.el);
    root.inert = false;
    bout.focus();
  }

  await reload();
  lobby();
  return { title: 'Arena', nav: 'arena', el: root, dispose() { closed = true; endFight(); } };
}
