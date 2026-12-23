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
import { elo, eloChange, fighter, newSeed, paintPair, problems, rulesText } from '../robot-info.ts';
import type { Screen } from '../screen.ts';
import { banner, missing } from '../widgets.ts';

export async function arenaScreen([mineId, foeId]: string[]): Promise<Screen> {
  const mj = await loadPhysics();
  let all: RobotRecord[] = [], ranks: Standings | null = null, me: RobotRecord | null = null, mode: 'ranked' | 'friendly' = foeId ? 'friendly' : 'ranked', choice = foeId ?? '';
  const root = h('div', { class: 'page arena' });
  let closed = false, busy = false, endFight = () => {};

  const legal = (r: RobotRecord) => !problems(mj, r.design).length;
  const canRank = (r: RobotRecord) => trained(r.brain) && legal(r);
  /** Whom a friendly can be against: any robot here, and those of other players on the leaderboard. */
  const foes = () => all.filter(r => r.id !== me?.id && legal(r));
  /** Another player's robot. Its brain is only fetched for a fight. */
  const visitor = (r: OnlineRobot): RobotRecord => ({ id: r.id, name: r.name, owner: 'other', design: r.design, brain: null, createdAt: 0, updatedAt: 0 });
  async function reload() {
    const [here, r] = await Promise.all([store.robots(), standings()]);
    ranks = r; all = [...here, ...(r?.board.filter(x => x.owner === 'other').map(visitor) ?? [])];
    const own = all.filter(r => r.owner === 'me' && !r.unusable);
    me = own.find(r => r.id === (me?.id ?? mineId)) ?? own.find(canRank) ?? own.find(legal) ?? own[0] ?? null;
  }
  const rated = (r: RobotRecord) => (r.owner === 'other' ? ranks?.board.find(x => x.id === r.id) : ranks?.of(r));

  // ---- choosing
  function lobby() {
    if (closed) return;
    const own = all.filter(r => r.owner === 'me' && !r.unusable);
    if (!own.length) {
      fill(root, h('div', { class: 'page-head' }, h('h1', {}, 'Arena')), h('div', { class: 'empty' }, h('h2', {}, 'You need a robot to fight'), h('p', {}, 'Copy a house robot or build your own, then come back.'), h('a', { class: 'btn main', href: '#/garage' }, 'Go to the garage')));
      return;
    }
    const list = foes(), foe = mode === 'ranked' ? null : list.find(r => r.id === choice) ?? list[0] ?? null;
    if (foe) choice = foe.id;
    const paints = me && foe ? paintPair(me.id, foe.id) : [undefined, undefined], bad = me ? problems(mj, me.design) : [];
    const stopper = !me ? 'Choose your robot.' : bad.length ? `${me.name} is not allowed in the ring: ${bad[0]}` : mode === 'friendly' ? (foe ? null : 'There is no opponent yet.')
      : !trained(me.brain) ? me.outdated ? `The training of ${me.name} is from an older version of the game. Train it again for ranked fights.` : `${me.name} needs training before a ranked fight.`
      : !ranks ? 'The leaderboard cannot be reached, so there are no ranked fights right now. Friendly fights still work.' : null;
    const label = (r: RobotRecord) => { const x = rated(r); return `${r.name}${x ? ` (${elo(x.elo)})` : ''}${trained(r.brain) || r.owner === 'other' ? '' : ', untrained'}`; };
    const mineSel = h('select', { 'data-testid': 'mine', onchange: () => { me = own.find(r => r.id === mineSel.value)!; lobby(); } }, own.map(r => h('option', { value: r.id, selected: r.id === me?.id }, label(r))));
    const group = (title: string, o: RobotRecord['owner']) => { const rs = list.filter(r => r.owner === o); return rs.length ? h('optgroup', { label: title }, rs.map(r => h('option', { value: r.id, selected: r.id === choice }, label(r)))) : null; };
    const foeSel = h('select', { 'data-testid': 'foe', onchange: () => { choice = foeSel.value; lobby(); } }, group('House robots', 'house'), group('Your robots', 'me'), group('Other players', 'other'));
    const focus = (document.activeElement as HTMLElement | null)?.dataset.testid, wasMode = document.activeElement instanceof HTMLInputElement && root.contains(document.activeElement);
    fill(root, h('div', { class: 'page-head' }, h('h1', {}, 'Arena'),
      segmented('Kind of fight', [{ value: 'ranked', label: 'Ranked' }, { value: 'friendly', label: 'Friendly' }], mode, v => { mode = v; lobby(); }, 'hide-legend')),
      h('div', { class: 'faceoff' },
        h('div', { class: 'corner' }, h('label', { class: 'field' }, 'Your robot', mineSel), me ? banner(me, { paint: paints[0], level: 'h2', rated: rated(me) }) : null),
        h('div', { class: 'middle' }, h('p', { class: 'versus' }, 'vs'),
          h('button', { type: 'button', class: 'btn main big', disabled: !!stopper || busy, onclick: () => void start(foe) }, busy ? 'Finding an opponent…' : 'Start the fight'),
          stopper ? h('p', { class: 'note', role: 'status' }, stopper) : h('p', { class: 'quiet' }, mode === 'ranked' ? 'Counts for the leaderboard. Both Elo scores change with the result.' : 'Just for fun. It never touches the leaderboard.'),
          me && stopper && (bad.length || !trained(me.brain)) ? h('a', { class: 'btn', href: `#/${bad.length ? 'build' : 'train'}/${me.id}` }, bad.length ? 'Open the workshop' : `Train ${me.name}`) : null),
        mode === 'ranked' ? h('div', { class: 'corner' }, h('div', { class: 'unknown' }, h('p', { class: 'versus', 'aria-hidden': 'true' }, '?'), h('h2', {}, 'A rival near your Elo'), h('p', {}, 'The server picks who you meet, from all players and the house, so nobody can choose easy wins.')))
          : h('div', { class: 'corner' }, h('label', { class: 'field' }, 'Opponent', foeSel), foe ? banner(foe, { paint: paints[1], level: 'h2', rated: rated(foe) }) : null)),
      h('p', { class: 'rules' }, rulesText()));
    if (focus) root.querySelector<HTMLElement>(`[data-testid="${focus}"]`)?.focus(); else if (wasMode) root.querySelector<HTMLElement>(`input[value="${mode}"]`)?.focus();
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
    const names: [string, string] = sides ? [sides[0].name, sides[1].name] : [a.name, b!.name], ids: [string, string] = sides ? [sides[0].id, sides[1].id] : [a.id, b!.id], paints = paintPair(...ids);
    const change = (i: 0 | 1) => h('div', { style: `--paint:${paints[i]}` }, h('dt', {}, names[i]), h('dd', {}, elo(sides![i].eloAfter), h('small', {}, eloChange(sides![i]))));
    const bout = showBout({
      match, seed: result.seed, result, names, ids, designs, elos: sides && [sides[0].eloBefore, sides[1].eloBefore], replay: false,
      panel: again => [sides ? h('dl', { class: 'elo-change', 'aria-label': 'New Elo' }, change(0), change(1)) : null,
        // A refused fight leaves this one on the page.
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn main', onclick: () => void start(b) }, 'Fight again'), again,
          h('button', { type: 'button', class: 'btn', onclick: () => void leave() }, 'Change robots'), h('a', { class: 'btn', href: `#/train/${a.id}` }, `Train ${a.name}`), sides ? h('a', { class: 'btn', href: '#/leaderboard' }, 'See the leaderboard') : null)],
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
