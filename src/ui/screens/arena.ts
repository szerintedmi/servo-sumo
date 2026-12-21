import { Match } from '../../core/match.ts';
import { loadPhysics } from '../../core/physics.ts';
import { CONTROL_DT, RULES } from '../../core/rules.ts';
import { type MatchRecord, type RobotRecord, store } from '../../store/index.ts';
import { fill, h, message, segmented, toast } from '../dom.ts';
import { elo, fighter, newSeed, paintPair, problems, resultText, rulesText } from '../robot-info.ts';
import type { Screen } from '../screen.ts';
import { Dohyo, RobotMeshes, Stage } from '../stage.ts';
import { banner } from '../widgets.ts';

/** How long to keep filming after the result, so the fall is visible. */
const AFTER = 1.5;
const COUNTDOWN: [number, string][] = [[1.1, 'Bow'], [2, 'Ready'], [2.7, 'Fight!']];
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
    const stopper = !me ? 'Choose your robot.' : bad.length ? `${me.name} is not allowed in the ring: ${bad[0]}` : mode === 'ranked' && !me.brain ? `${me.name} needs training before a ranked fight.` : !foe ? 'No trained opponent is available for a ranked fight.' : null;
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
      match = new Match(mj, fighter(a), fighter(b), seed);
      const o = match.run();
      result = await store.recordMatch({ id: crypto.randomUUID(), seed, ranked: mode === 'ranked', robots: [a.id, b.id], winner: o.winner, reason: o.reason, time: o.time });
      if (closed) { match.dispose(); return; }
      match.reset(seed);
    } catch (e) { match?.dispose(); toast(`The fight could not start. ${message(e)}`, true); return; }
    show(match, a, b, result);
  }

  function show(m: Match, a: RobotRecord, b: RobotRecord, result: MatchRecord) {
    const paints = paintPair(a.id, b.id), names: [string, string] = [a.name, b.name];
    const stage = new Stage(`${a.name} fights ${b.name}`, { far: 4.5 }), floor = new Dohyo(RULES.ringRadius), bots = new RobotMeshes(m.arena, paints);
    stage.look([0, -2.8, 1.6], [0, 0, -.12]);
    stage.scene.add(floor.group, bots.group);
    const call = h('p', { class: 'call', role: 'status' }), time = h('b', { class: 'clock' }), hint = h('small', {}), end = h('div', { class: 'result' });
    let speed = 1, intro = 0, clock = 0, after = 0, over = false;

    const skip = h('button', { type: 'button', class: 'btn', onclick: () => { intro = Infinity; while (!step()) { /* run to the end */ } finish(); } }, 'Skip to the result');
    const speeds = segmented('Speed', [{ value: '1', label: '1x' }, { value: '2', label: '2x' }, { value: '4', label: '4x' }], '1', v => { speed = +v; }, 'hide-legend');
    const controls = h('div', { class: 'row controls' }, speeds, skip);
    /** One physics tick. True once the fall has played out. */
    function step(): boolean {
      const o = m.arena.outcome;
      if (o && (o.reason === 'glitch' || (after += CONTROL_DT) > AFTER)) return true;
      m.step(); bots.capture();
      return false;
    }
    stage.onframe = dt => {
      if (intro < COUNTDOWN[1][0]) {
        intro += dt;
        call.textContent = (COUNTDOWN.find(c => intro < c[0]) ?? COUNTDOWN[2])[1];
      } else if (!over) {
        if (intro < COUNTDOWN[2][0]) { intro += dt; call.textContent = COUNTDOWN[2][1]; } else if (call.textContent) call.textContent = '';
        clock += dt * speed;
        while (!over && clock >= CONTROL_DT) { clock -= CONTROL_DT; if (step()) finish(); }
      }
      bots.draw(over ? 1 : clock / CONTROL_DT);
      floor.set(m.arena.radius());
      time.textContent = String(Math.max(0, Math.ceil(RULES.timeLimit - (m.arena.outcome?.time ?? m.arena.time))));
      hint.textContent = m.arena.radius() < RULES.ringRadius ? 'The ring is shrinking' : 'seconds left';
    };
    function finish() {
      if (over) return;
      over = true; bots.draw(1); call.textContent = '';
      const o = m.arena.outcome;
      if (o && (o.winner !== result.winner || o.reason !== result.reason)) console.warn('The replay ended differently from the stored result.', o, result);
      controls.hidden = true; stage.shift(.52);
      const change = (i: 0 | 1) => { const s = result.sides[i], d = Math.round(s.eloAfter) - Math.round(s.eloBefore); return h('div', { style: `--paint:${paints[i]}` }, h('dt', {}, s.name), h('dd', {}, elo(s.eloAfter), h('small', {}, `${d >= 0 ? '+' : '−'}${Math.abs(d)}`))); };
      const again = h('button', { type: 'button', class: 'btn main', onclick: () => void leave(true) }, 'Fight again');
      fill(end, h('h2', {}, result.winner === null ? (result.reason === 'glitch' ? 'No result' : 'A draw') : `${names[result.winner]} wins`), h('p', {}, resultText(result, names)),
        result.ranked ? h('dl', { class: 'elo-change', 'aria-label': 'New Elo' }, change(0), change(1)) : null,
        h('div', { class: 'row' }, again, h('button', { type: 'button', class: 'btn', onclick: () => void leave(false) }, 'Change robots'), h('a', { class: 'btn', href: `#/train/${a.id}` }, `Train ${a.name}`)));
      again.focus({ preventScroll: true });
    }
    async function leave(again: boolean) {
      endFight();
      await reload();
      if (closed) return;
      lobby();
      if (again && foe) await fight();
    }
    endFight = () => { bots.dispose(); m.dispose(); floor.dispose(); stage.dispose(); endFight = () => {}; };
    const plate = (i: 0 | 1) => h('span', { class: 'plate', style: `--paint:${paints[i]}` }, names[i]);
    fill(root, h('h1', { class: 'sr' }, `${a.name} against ${b.name}`), h('div', { class: 'bout' }, stage.el, h('div', { class: 'scorebar' }, plate(0), h('div', {}, time, hint), plate(1)), call, end), controls);
    skip.focus({ preventScroll: true });
  }

  await reload();
  if (foeId && !all.find(r => r.id === foeId)?.brain) mode = 'friendly';
  lobby();
  return { title: 'Arena', nav: 'arena', el: root, dispose() { closed = true; endFight(); } };
}
