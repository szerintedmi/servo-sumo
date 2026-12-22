import { type Fighter, Match } from '../../core/match.ts';
import { loadPhysics } from '../../core/physics.ts';
import { RULES } from '../../core/rules.ts';
import { type MatchRecord, type RobotRecord, store } from '../../store/index.ts';
import { showBout } from '../bout.ts';
import { fill, h, message, segmented, toast } from '../dom.ts';
import { elo, fighter, newSeed, paintPair, problems, rulesText } from '../robot-info.ts';
import type { Screen } from '../screen.ts';
import { banner } from '../widgets.ts';

const CLOSEST = 'closest';

export async function arenaScreen([mineId, foeId]: string[]): Promise<Screen> {
  const mj = await loadPhysics();
  let all: RobotRecord[] = [], me: RobotRecord | null = null, foe: RobotRecord | null = null, mode: 'ranked' | 'friendly' = 'ranked', choice = foeId || CLOSEST;
  const root = h('div', { class: 'page arena' });
  let closed = false, endFight = () => {};

  const legal = (r: RobotRecord) => !problems(mj, r.design).length;
  const canRank = (r: RobotRecord) => !!r.brain && legal(r);
  const foes = () => all.filter(r => r.id !== me?.id && legal(r) && (mode === 'friendly' || r.brain));
  function closest(): RobotRecord | null {
    if (!me) return null;
    return foes().filter(canRank).sort((a, b) => Math.abs(a.elo - me!.elo) - Math.abs(b.elo - me!.elo))[0] ?? null;
  }
  async function reload() {
    all = await store.robots();
    const own = all.filter(r => r.owner === 'me');
    me = own.find(r => r.id === (me?.id ?? mineId)) ?? own.find(canRank) ?? own.find(legal) ?? own[0] ?? null;
  }

  // ---- choosing
  function lobby() {
    if (closed) return;
    const own = all.filter(r => r.owner === 'me');
    if (!own.length) {
      fill(root, h('div', { class: 'page-head' }, h('h1', {}, 'Arena')), h('div', { class: 'empty' }, h('h2', {}, 'You need a robot to fight'), h('p', {}, 'Copy a house robot or build your own, then come back.'), h('a', { class: 'btn main', href: '#/garage' }, 'Go to the garage')));
      return;
    }
    const list = foes();
    if (choice !== CLOSEST && !list.some(r => r.id === choice)) choice = CLOSEST;
    if (choice === CLOSEST && mode === 'friendly') choice = (closest() ?? list[0])?.id ?? CLOSEST;
    foe = choice === CLOSEST ? closest() : list.find(r => r.id === choice) ?? null;
    const paints = me && foe ? paintPair(me.id, foe.id) : [undefined, undefined];
    const bad = me ? problems(mj, me.design) : [];
    const stopper = !me ? 'Choose your robot.' : bad.length ? `${me.name} is not allowed in the ring: ${bad[0]}` : mode === 'ranked' && !me.brain ? me.outdated ? `The training of ${me.name} is from an older version of the game. Train it again for ranked fights.` : `${me.name} needs training before a ranked fight.` : !foe ? 'No trained opponent is available for a ranked fight.' : null;
    const label = (r: RobotRecord) => `${r.name} (${elo(r.elo)})${r.brain ? '' : ', untrained'}`;
    const mineSel = h('select', { 'data-testid': 'mine', onchange: () => { me = own.find(r => r.id === mineSel.value)!; lobby(); } }, own.map(r => h('option', { value: r.id, selected: r.id === me?.id }, label(r))));
    const opts = (o: 'me' | 'house') => list.filter(r => r.owner === o).map(r => h('option', { value: r.id, selected: r.id === choice }, label(r)));
    const foeSel = h('select', { 'data-testid': 'foe', onchange: () => { choice = foeSel.value; lobby(); } },
      mode === 'ranked' ? h('option', { value: CLOSEST, selected: choice === CLOSEST }, 'Closest Elo') : null, h('optgroup', { label: 'House robots' }, opts('house')), opts('me').length ? h('optgroup', { label: 'Your robots' }, opts('me')) : null);
    const focus = (document.activeElement as HTMLElement | null)?.dataset.testid, wasMode = document.activeElement instanceof HTMLInputElement && root.contains(document.activeElement);
    fill(root, h('div', { class: 'page-head' }, h('h1', {}, 'Arena'),
      segmented('Kind of fight', [{ value: 'ranked', label: 'Ranked' }, { value: 'friendly', label: 'Friendly' }], mode, v => { mode = v; choice = v === 'ranked' ? CLOSEST : choice; lobby(); }, 'hide-legend')),
      h('div', { class: 'faceoff' },
        h('div', { class: 'corner' }, h('label', { class: 'field' }, 'Your robot', mineSel), me ? banner(me, { paint: paints[0], level: 'h2' }) : null),
        h('div', { class: 'middle' }, h('p', { class: 'versus' }, 'vs'),
          h('button', { type: 'button', class: 'btn main big', disabled: !!stopper, onclick: () => void fight() }, 'Start the fight'),
          stopper ? h('p', { class: 'note', role: 'status' }, stopper) : h('p', { class: 'quiet' }, mode === 'ranked' ? 'Both Elo scores change with the result.' : 'Just for fun. No Elo at stake.'),
          me && stopper && (bad.length || !me.brain) ? h('a', { class: 'btn', href: `#/${bad.length ? 'build' : 'train'}/${me.id}` }, bad.length ? 'Open the workshop' : `Train ${me.name}`) : null),
        h('div', { class: 'corner' }, h('label', { class: 'field' }, 'Opponent', foeSel), foe ? banner(foe, { paint: paints[1], level: 'h2' }) : null)),
      h('p', { class: 'rules' }, rulesText()));
    if (focus) root.querySelector<HTMLElement>(`[data-testid="${focus}"]`)?.focus(); else if (wasMode) root.querySelector<HTMLElement>(`input[value="${mode}"]`)?.focus();
  }

  // ---- fighting
  async function fight() {
    if (!me || !foe) return;
    const a = me, b = foe, seed = newSeed();
    let match: Match | null = null, result: MatchRecord;
    try {
      // Fights replay exactly from their seed, so settle and store the result first, then show it. Leaving can't dodge a loss.
      const fighters: [Fighter, Fighter] = [fighter(a), fighter(b)], rules = { ...RULES };
      match = new Match(mj, ...fighters, seed, rules);
      const o = match.run();
      result = await store.recordMatch({ id: crypto.randomUUID(), seed, ranked: mode === 'ranked', robots: [a.id, b.id], fighters, rules, winner: o.winner, reason: o.reason, time: o.time });
      if (closed) { match.dispose(); return; }
      match.reset(seed);
    } catch (e) { match?.dispose(); toast(`The fight could not start. ${message(e)}`, true); return; }
    show(match, a, b, result);
  }

  function show(match: Match, a: RobotRecord, b: RobotRecord, result: MatchRecord) {
    const names: [string, string] = [a.name, b.name], ids: [string, string] = [a.id, b.id], paints = paintPair(...ids);
    const change = (i: 0 | 1) => { const s = result.sides[i], d = Math.round(s.eloAfter) - Math.round(s.eloBefore); return h('div', { style: `--paint:${paints[i]}` }, h('dt', {}, s.name), h('dd', {}, elo(s.eloAfter), h('small', {}, `${d >= 0 ? '+' : '−'}${Math.abs(d)}`))); };
    const bout = showBout({
      match, seed: result.seed, result, names, ids, designs: [a.design, b.design], elos: [result.sides[0].eloBefore, result.sides[1].eloBefore], replay: false,
      panel: again => [result.ranked ? h('dl', { class: 'elo-change', 'aria-label': 'New Elo' }, change(0), change(1)) : null,
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn main', onclick: () => void leave(true) }, 'Fight again'), again,
          h('button', { type: 'button', class: 'btn', onclick: () => void leave(false) }, 'Change robots'), h('a', { class: 'btn', href: `#/train/${a.id}` }, `Train ${a.name}`))],
    });
    async function leave(again: boolean) {
      endFight();
      await reload();
      if (closed) return;
      lobby();
      if (again && foe) await fight();
    }
    endFight = () => { endFight = () => {}; bout.dispose(); };
    fill(root, bout.el);
    bout.focus();
  }

  await reload();
  if (foeId && !all.find(r => r.id === foeId)?.brain) mode = 'friendly';
  lobby();
  return { title: 'Arena', nav: 'arena', el: root, dispose() { closed = true; endFight(); } };
}
