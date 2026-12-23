import { CylinderGeometry, Mesh, MeshStandardMaterial } from 'three';
import { Arena } from '../../core/arena.ts';
import { type Check, compare, MIN_ROUNDS, opponents, verdict } from '../../core/keep.ts';
import { lessonPlan, planLeft } from '../../core/lessons.ts';
import { loadPhysics } from '../../core/physics.ts';
import { type Brain, type Net, newBrain, Policy } from '../../core/policy.ts';
import { CONTROL_DT, RULES } from '../../core/rules.ts';
import { brainKind, sameNet, trained } from '../../core/brains.ts';
import { AUTO_BASICS, Average, type Drill, DRILL_ES, Trainer } from '../../core/training.ts';
import { browserPool } from '../../workers/browser-pool.ts';
import { Rng } from '../../core/rng.ts';
import type { WorkerPool } from '../../workers/protocol.ts';
import { Elsewhere, type RobotRecord, store } from '../../store/index.ts';
import { BRAIN_NAME, brainPicker, retag } from '../brain.ts';
import { ScoreChart } from '../chart.ts';
import { ask, fill, h, message, segmented, toast } from '../dom.ts';
import { icon, type IconName } from '../icons.ts';
import { fighter, fittedBrain, motorsOf, newSeed, PAINT, paintOf, paintPair, problems, untrainedNote } from '../robot-info.ts';
import { go, type Screen } from '../screen.ts';
import { type Snapshot, Snapshots } from '../timeline.ts';
import { Dohyo, disposeTree, RobotMeshes, Stage } from '../stage.ts';
import { copyInstead, locked, missing, picture, robotHeader, unusable } from '../widgets.ts';

type Lesson = Drill | 'auto';
type Effort = 'quiet' | 'normal' | 'full';
const DRILL: Record<Drill, { name: string; doing: string }> = {
  move: { name: 'Move', doing: 'chasing the mark' }, push: { name: 'Push', doing: 'pushing a crate' }, spar: { name: 'Spar', doing: 'sparring' },
};
const LESSON_ICON: Record<Lesson, IconName> = { auto: 'auto', move: 'move', push: 'push', spar: 'fight' };
const spare = Math.max(1, (navigator.hardwareConcurrency || 4) - 2);
const WORKERS: Record<Effort, number> = { quiet: Math.min(2, spare), normal: Math.max(1, Math.min(6, Math.round(spare / 2))), full: Math.min(12, spare) };
const EFFORT_KEY = 'servo-sumo-effort', VIEW_KEY = 'servo-sumo-view';
/** Partner id for the robot's own last saved brain. */
const PAST = 'past';

export async function trainingScreen([id]: string[]): Promise<Screen> {
  const [mj, all] = await Promise.all([loadPhysics(), store.robots()]), found = all.find(r => r.id === id);
  if (!found || found.owner !== 'me') throw missing();
  if (found.unusable) throw unusable();
  if (found.training) throw locked(found);
  let robot = found;
  const bad = problems(mj, robot.design), others = all.filter(r => r.id !== robot.id && !problems(mj, r.design).length);
  const trainedHouse = others.filter(r => r.owner === 'house' && r.brain);
  const partners = new Set((trainedHouse.length ? trainedHouse : others.filter(r => r.owner === 'house')).map(r => r.id));
  /** Saved on this page, so a fight comes next. */
  let ready = false;
  const head = robotHeader(robot, 'train', { built: !bad.length, trained: trained(robot.brain) });
  let lesson: Lesson = trained(robot.brain) ? 'spar' : 'auto', effort = (localStorage.getItem(EFFORT_KEY) ?? 'normal') as Effort;
  if (!(effort in WORKERS)) effort = 'normal';

  /** The brain being worked on. `gained` counts rounds that are not saved yet. */
  let work = fittedBrain(robot.design, robot.brain), gained = 0;
  /** Rounds behind the robot in total, and how many of them are saved. The chart and timeline count in these. */
  let total = work.generations, savedAt = total;
  /** The brain chosen for the next training, and whether `work` is a new one that would replace what is saved. */
  let choice: Net | undefined = work.net, over = false, saving = false;
  /** The page itself changed the lesson from sparring to the basics, for a new brain. */
  let nudged = false;
  /** Rounds of the lesson "Auto" so far, and how many of them are saved, so that it goes on where it stopped. */
  let taught = 0, taughtAt = 0;
  const autoLeft = () => planLeft(lessonPlan('auto', Infinity), taught);
  const snaps = new Snapshots();
  interface Began { drill: Drill; brain: Brain; round: number; taught: number }
  let run: { stopped: boolean; pool: WorkerPool; trainer: Trainer | null; /** The brain its drill began with. */ began: Began | null; checking: boolean; done: Promise<void> } | null = null, closed = false;
  /** How the last training did in its check. If that went back to an older brain, `newest` is the one that wasn't kept. */
  let outcome: { text: string; back: boolean; newest: { brain: Brain; round: number; taught: number } | null } | null = null;

  /** Everyone it could spar with. Its past self is the brain it had when last saved. */
  function partnersOnOffer(): RobotRecord[] { return robot.brain ? [{ ...robot, id: PAST, name: 'Its past self' }, ...others] : others; }
  const chosen = () => partnersOnOffer().filter(r => partners.has(r.id));

  // ---- view: the current brain, or an earlier one from the timeline
  const stage = new Stage('The robot practising', { far: 4.5 });
  stage.look([0, -2.3, 1.5], [0, 0, -.05]);
  const floor = new Dohyo(RULES.ringRadius);
  const mark = new Mesh(new CylinderGeometry(.06, .06, .006, 32).rotateX(Math.PI / 2), new MeshStandardMaterial({ color: '#f0bd45' }));
  mark.receiveShadow = true;
  stage.scene.add(floor.group, mark);
  let demo: { arena: Arena; meshes: RobotMeshes; me: Policy; foe: Policy | null; drill: Drill; ended: number; rng: Rng } | null = null, clock = 0;
  let liveDrill: Drill = 'move', past: Snapshot | null = null, watchFoe = 'any', viewOn = localStorage.getItem(VIEW_KEY) !== 'off';
  /** The brain that training has reached, or that was kept in the end. */
  const current = () => (run ? snaps.newest!.theta : work.theta);
  function endDemo() { demo?.meshes.dispose(); demo?.arena.dispose(); demo = null; }
  function startDemo(seed = newSeed()) {
    endDemo();
    if (bad.length || !viewOn) return;
    const rng = new Rng(seed), drill = past?.drill ?? liveDrill, pool = chosen(), foe = drill !== 'spar' ? null : pool.find(r => r.id === watchFoe) ?? pool[rng.int(pool.length)] ?? null;
    const arena = new Arena(mj, robot.design, foe ? { kind: 'robot', design: foe.design } : drill === 'push' ? { kind: 'crate', mass: rng.int(2) ? 1.5 : 3 } : { kind: 'none' });
    demo = {
      arena, drill, rng, ended: 0, me: new Policy(arena.motors[0].length, past?.theta ?? current(), work.net), foe: foe && new Policy(arena.motors[1].length, fittedBrain(foe.design, foe.brain).theta, foe.brain?.net),
      meshes: new RobotMeshes(arena, foe ? paintPair(robot.id, foe.id) : [PAINT[paintOf(robot.id)], '#b98a4e']),
    };
    arena.reset(seed); newMark(); demo.meshes.capture(); demo.meshes.capture();
    stage.scene.add(demo.meshes.group);
    mark.visible = drill === 'move';
    against.textContent = foe ? `against ${foe.name}` : '';
  }
  function newMark() { const { rng, arena } = demo!, a = rng.range(0, 2 * Math.PI), r = .8 * RULES.ringRadius * Math.sqrt(rng.next()); arena.target = { x: r * Math.cos(a), y: r * Math.sin(a) }; }
  stage.onframe = dt => {
    if (!demo) return;
    clock += dt;
    while (clock >= CONTROL_DT) {
      clock -= CONTROL_DT;
      const { arena, me, foe } = demo;
      arena.step(me, foe); demo.meshes.capture();
      const p = arena.pose(0), t = arena.target;
      if (mark.visible && Math.hypot(p.x - t.x, p.y - t.y) < .14) newMark();
      if (arena.outcome?.reason === 'glitch' || (arena.outcome && (demo.ended += CONTROL_DT) > 1.2) || (demo.drill !== 'spar' && arena.time > 12)) { startDemo(); if (!demo) return; }
    }
    floor.set(demo.arena.radius());
    mark.position.set(demo.arena.target.x, demo.arena.target.y, .004);
    demo.meshes.draw(clock / CONTROL_DT);
  };

  // ---- timeline
  const chart = new ScoreChart(total), badge = h('p', { class: 'badge', 'data-testid': 'watching' }), against = h('span', { class: 'against' });
  const slide = h('input', { type: 'range', class: 'time', 'aria-label': 'Round to watch', 'aria-describedby': 'time-help' });
  const back = h('button', { type: 'button', class: 'btn', onclick: () => { watch(null); slide.focus(); } }, 'Back to live');
  const foeSel = h('select', { onchange: () => { watchFoe = foeSel.value; startDemo(); } }), foeBox = h('label', { class: 'watch-foe' }, 'Watch it against', foeSel);
  const viewBtn = h('button', { type: 'button', class: 'btn', onclick: () => { viewOn = !viewOn; localStorage.setItem(VIEW_KEY, viewOn ? 'on' : 'off'); applyView(); } });
  const viewOff = h('p', { class: 'view-off' }, 'The view is off, which leaves more of the computer to the training.');
  const timeHelp = h('p', { class: 'quiet', id: 'time-help' });
  const timeBox = h('div', { class: 'timeline' }, slide);
  const progress = h('section', { class: 'progress' }, h('div', { class: 'row' }, h('h2', {}, 'Progress'), timeHelp), timeBox, chart.el);

  /** Looks at another brain, or at the current one again with null. Each look starts from the same marks, so brains compare fairly. */
  function watch(s: Snapshot | null) {
    if (s?.round === total) s = null;
    if (s === past) { drawTimeline(); return; }
    past = s;
    startDemo(past ? 7 : undefined); drawTimeline();
  }
  slide.addEventListener('input', () => watch(snaps.list[snaps.nearest(+slide.value)]));
  slide.addEventListener('keydown', e => {
    const by = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -8, PageUp: 8 }[e.key];
    if (!by) return;
    e.preventDefault();
    const at = snaps.nearest(past?.round ?? total);
    watch(snaps.list[Math.max(0, Math.min(snaps.list.length - 1, at + by))]);
  });
  function drawTimeline() {
    const first = snaps.list[0].round, drill = past?.drill ?? liveDrill, at = past?.round ?? total;
    // The newest round, which isn't the current one if training went back.
    const end = Math.max(total, snaps.newest!.round), older = end > total;
    slide.min = String(first); slide.max = String(Math.max(end, first + 1)); slide.value = String(end > first ? at : first + 1);
    slide.disabled = snaps.list.length < 2;
    slide.style.setProperty('--at', `${end > first ? (at - first) / (end - first) * 100 : 100}%`);
    slide.setAttribute('aria-valuetext', past ? `Round ${at} of ${end}, ${DRILL[drill].doing}` : older ? `Kept, round ${total} of ${end}` : `Live, round ${total}`);
    badge.className = past ? 'badge past' : 'badge';
    fill(badge, h('b', {}, past ? `${at > total ? 'Not kept' : 'Looking back'}: round ${at} of ${end}` : run ? `Live: round ${total}` : older ? `Kept: round ${total} of ${end}` : `Newest: round ${total}`), ', ', DRILL[drill].doing, ' ', against);
    back.textContent = run ? 'Back to live' : older ? 'Back to the kept one' : 'Back to newest'; back.hidden = !past;
    timeHelp.textContent = 'Drag to see how it moved in earlier rounds.';
    progress.hidden = !run && snaps.list.length < 2;
    chart.show(snaps.list.map(s => s.round), past?.round ?? null, older ? total : null);
    foeBox.hidden = drill !== 'spar' || !viewOn || chosen().length < 2;
  }
  function drawFoes() {
    const list = chosen();
    if (!list.some(r => r.id === watchFoe)) watchFoe = 'any';
    fill(foeSel, h('option', { value: 'any', selected: watchFoe === 'any' }, 'Anyone'), list.map(r => h('option', { value: r.id, selected: r.id === watchFoe }, r.name)));
  }
  function applyView() {
    viewBtn.textContent = viewOn ? 'Turn view off' : 'Turn view on';
    stage.el.hidden = !viewOn; viewOff.hidden = viewOn; stage.setActive(viewOn);
    if (viewOn) startDemo(); else endDemo();
    drawTimeline();
  }
  /** Adds the newest brain to the timeline. The live view picks it up without interrupting what the robot is doing. */
  function remember(theta: ArrayLike<number>) {
    snaps.add(total, liveDrill, theta);
    if (demo && !past) demo.me.theta = current();
  }

  // ---- training
  /** Works on another brain from here on. */
  function use(b: Brain, fresh: boolean) {
    endDemo(); outcome = null;
    work = b; over = fresh; gained = 0; total = savedAt = b.generations; past = null;
    // `taughtAt` stays that of the saved brain, for the way back.
    taught = fresh ? 0 : taughtAt;
    picker.set(choice = b.net);
    chart.restart(total); snaps.restart(); remember(work.theta); startDemo();
    if (!fresh) unnudge();
  }
  const pickLesson = (l: Lesson) => lessons.querySelector<HTMLInputElement>(`input[value="${l}"]`)!.click();
  /** The trained brain is back, and with it the lesson it was in. */
  function unnudge() { if (nudged) pickLesson('spar'); nudged = false; }
  const switching = () => !sameNet(choice, work.net);
  /** Whether training can go ahead with the chosen brain. Starting over is asked first if there is training to lose. */
  async function agree(): Promise<boolean> {
    const want = picker.read();
    if (!want) return false;
    if (sameNet(want.net, work.net)) return true;
    const kind = BRAIN_NAME[brainKind(want.net)].toLowerCase();
    if ((gained || trained(work)) && await ask('Start over with another brain?', [h('p', {}, `A ${kind} brain can't take over what ${robot.name} has learned, so it starts from nothing.`),
      h('p', {}, gained ? `${gained} new ${gained === 1 ? 'round is' : 'rounds are'} not saved and will be lost. ` : '', trained(robot.brain) ? `Its saved training is kept until you save the new training. Duplicate the robot in the garage to keep both.` : '')],
      [{ value: '', label: 'Keep this brain' }, { value: 'ok', label: 'Start over', kind: 'main' }]) !== 'ok') { if (!closed) { picker.set(choice = work.net); unnudge(); render(); } return false; }
    if (closed) return false;
    use(newBrain(motorsOf(robot.design), newSeed(), true, want.net), true);
    return true;
  }
  async function start() {
    if (saving || needsPartner() || !await agree()) return;
    const plan: [Drill, number][] = lesson === 'auto' ? autoLeft() : [[lesson, Infinity]];
    const sparring = chosen().map(fighter);
    let pool: WorkerPool;
    try { pool = browserPool(WORKERS[effort]); } catch (e) { toast(`Training could not start. ${message(e)}`, true); render(); return; }
    const me: NonNullable<typeof run> = { stopped: false, pool, trainer: null, began: null, checking: false, done: Promise.resolve() };
    // From the kept brain on, what came after it is history.
    chart.cut(total); snaps.cut(total); if (past && past.round > total) past = null;
    run = me; ready = false; outcome = null;
    // Driven by the workers' replies rather than frames, so it carries on in a background tab.
    me.done = (async () => {
      let failed = false;
      try {
        for (const [drill, limit] of plan) {
          status(drill, 0, limit, null);
          await pool.setJob({ design: robot.design, motorIds: work.motors, net: work.net, drill, sparring: drill === 'spar' ? sparring : [] });
          if (me.stopped) break;
          liveDrill = drill; chart.startLesson(); if (!past) startDemo(); drawTimeline();
          const t = me.trainer = new Trainer(pool, work, newSeed(), { ...DRILL_ES[drill], ...(drill === 'spar' && { rivals: sparring.length }) }), base = total, average = new Average();
          me.began = { drill, brain: work, round: total, taught };
          while (!me.stopped && t.generation < limit) {
            const from = performance.now(), p = await t.step();
            if (closed) return;
            total = base + p.generation; gained = total - savedAt; if (lesson === 'auto') taught++;
            chart.push(total - 1, drill, p.score, average.add(p.score)); remember(t.theta); drawTimeline();
            status(drill, p.generation, limit, (performance.now() - from) / 1000);
          }
          bank(me);
          if (me.stopped) break;
        }
      } catch (e) {
        bank(me); failed = !me.stopped;
        if (failed && !closed) toast(`Training stopped early. ${message(e)} What it learned so far is kept.`, true);
      } finally {
        pool.dispose();
        if (!failed) await check(me, sparring);
        if (run === me) run = null; if (!closed) { stage.setLight(false); if (wentBack()) { if (past?.round === total) past = null; if (!past) startDemo(); } render(); }
      }
    })();
    stage.setLight(true); render();
  }
  /** Moves what the running lesson has learned into `work`. */
  function bank(r: NonNullable<typeof run>) { if (r.trainer?.generation) work = r.trainer.brain(); r.trainer = null; if (!closed) { remember(work.theta); drawTimeline(); } }
  /** Compares what the last drill made of the robot with what it began with, and goes back if it did harm. Without an answer the newest stays. */
  async function check(r: NonNullable<typeof run>, sparring: ReturnType<typeof fighter>[]) {
    const { began } = r;
    if (closed || !began || total - began.round < MIN_ROUNDS) return;
    let c: Check;
    r.checking = true; render();
    try {
      // The old workers ended in the middle of a round.
      r.pool = browserPool(WORKERS[effort]);
      await r.pool.setJob({ design: robot.design, motorIds: work.motors, net: work.net, drill: began.drill, sparring: began.drill === 'spar' ? sparring : [] });
      c = await compare(r.pool, began.drill, opponents(began.drill, sparring.length), began.brain, work);
    } catch (e) {
      // Skipped, or the page is closing.
      if (r.checking && !closed) toast(`The new brain could not be checked, so it was kept. ${message(e)}`, true);
      return;
    } finally { r.checking = false; r.pool.dispose(); }
    if (closed) return;
    outcome = { text: verdict(c, c.back ? began.round : total, total), back: c.back, newest: c.back ? { brain: work, round: total, taught } : null };
    if (!c.back) return;
    snaps.put({ round: began.round, drill: began.drill, theta: Float32Array.from(began.brain.theta) });
    work = began.brain; total = began.round; gained = total - savedAt; taught = began.taught;
  }
  const wentBack = () => !!outcome?.back;
  function skip() { if (run?.checking) { run.checking = false; run.pool.dispose(); } }
  /** The player wants the newest brain although it did worse. */
  function keepNewest() {
    const n = outcome!.newest!;
    work = n.brain; total = n.round; gained = total - savedAt; taught = n.taught; outcome = null; past = null;
    startDemo(); render();
  }
  async function stop() { const r = run; if (!r) return; r.stopped = true; if (closed || !r.checking) r.pool.dispose(); await r.done; }
  async function keep(leaving = false) {
    await stop();
    // The check may have gone back to what is saved, or to a new brain that knows nothing. Neither is worth saving over the robot's.
    if (!gained) { if (outcome) toast(outcome.text); render(); return; }
    saving = true; render();
    try {
      robot = await store.update(robot.id, { brain: work }, robot);
      toast(`Saved. ${robot.name} has trained for ${work.generations} rounds.${leaving && outcome?.back ? ` ${outcome.text}` : ''}`); renderPartners(); gained = 0; savedAt = total; taughtAt = taught; ready = true; over = nudged = false; head.way({ trained: true }); retag(head.el, robot);
    } catch (e) {
      const copy = e instanceof Elsewhere ? await copyInstead(e, { name: robot.name, design: robot.design, brain: work }) : null;
      if (copy) { gained = 0; if (!leaving) go(`#/train/${copy.id}`); } else if (!(e instanceof Elsewhere)) toast(`Could not save. ${message(e)}`, true);
    }
    saving = false; render();
  }
  async function discard() {
    await stop(); outcome = null;
    if (over) { use(fittedBrain(robot.design, robot.brain), false); render(); return; }
    work = fittedBrain(robot.design, robot.brain); gained = 0; total = savedAt; taught = taughtAt; picker.set(choice = work.net);
    chart.cut(total); snaps.cut(total); past = null;
    remember(work.theta); startDemo(); render();
  }

  // ---- controls
  const now = h('p', { class: 'now' }), counter = h('b', { class: 'count', 'data-testid': 'rounds' }), pace = h('span', { class: 'quiet' }), actions = h('div', { class: 'row' }), result = h('p', { class: 'result-note', role: 'status', 'data-testid': 'kept', hidden: true });
  const lessonBox = h('div', {}), partnerBox = h('fieldset', { class: 'partners' }), setup = h('fieldset', { class: 'plain' });
  const picker = brainPicker(work.motors.length, work.net, net => {
    choice = net;
    // A brain that starts from nothing has to learn the basics first.
    if (switching() && lesson === 'spar') { pickLesson('auto'); nudged = true; } else { if (!switching()) unnudge(); render(); }
  });
  const picked = h('span', { class: 'quiet', role: 'status', 'data-testid': 'picked' });
  const partnerFold = h('details', { class: 'fold' }, h('summary', {}, 'Sparring partners ', picked), partnerBox);
  function status(drill: Drill, g: number, limit: number, secs: number | null) {
    now.textContent = `Now ${DRILL[drill].doing}${limit === Infinity && lesson === 'auto' ? ', until you stop it' : ''}`;
    drawCourse(drill, basics(limit - g));
    counter.textContent = String(total);
    pace.textContent = secs === null ? 'Warming up…' : `${secs < 10 ? secs.toFixed(1) : Math.round(secs)} seconds per round`;
  }
  /** How much of a basic lesson is done when `left` rounds of it remain. */
  const basics = (left: number) => (left < Infinity ? 1 - left / AUTO_BASICS : 0);
  /** The three lessons of "Auto", and how far it is. */
  const course = h('ol', { class: 'course' });
  function drawCourse(on: Drill | null = null, share = 0) {
    const all = ['move', 'push', 'spar'] as const, at = on ? all.indexOf(on) : -1;
    course.hidden = lesson !== 'auto';
    fill(course, all.map((d, i) => h('li', { class: i < at ? 'done' : i === at ? 'on' : '', 'aria-current': i === at ? 'step' : null }, icon(i < at ? 'check' : LESSON_ICON[d]), DRILL[d].name, i === at && d !== 'spar' ? h('i', { style: `width:${Math.round(share * 100)}%` }) : null)));
  }
  const needsPartner = () => (lesson === 'spar' || lesson === 'auto') && !chosen().length;
  function partnersChanged() {
    drawFoes(); picked.textContent = `${chosen().length} of ${partnersOnOffer().length}`;
    if (!run && !past && liveDrill === 'spar') startDemo();
    if (!run) render();
  }
  function renderPartners() {
    const list = partnersOnOffer();
    const box = (r: RobotRecord) => h('label', { class: 'check' }, h('input', {
      type: 'checkbox', value: r.id, checked: partners.has(r.id), onchange: (e: Event) => { if ((e.target as HTMLInputElement).checked) partners.add(r.id); else partners.delete(r.id); partnersChanged(); },
    }), picture(r), h('span', {}, r.name, h('small', {}, r.brain ? `${r.brain.generations} rounds${r.brain.net ? `, ${BRAIN_NAME[brainKind(r.brain.net)].toLowerCase()} brain` : ''}` : 'untrained')));
    const set = (label: string, on: boolean) => h('button', { type: 'button', class: 'btn small', 'aria-label': `${label} partners`, onclick: () => {
      for (const r of list) if (on) partners.add(r.id); else partners.delete(r.id);
      for (const i of partnerBox.querySelectorAll<HTMLInputElement>('input')) i.checked = on;
      partnersChanged();
    } }, label);
    const self = list.filter(r => r.id === PAST), house = list.filter(r => r.owner === 'house'), mine = list.filter(r => r.owner === 'me' && r.id !== PAST);
    const group = (label: string, rs: RobotRecord[]) => rs.length ? h('div', { role: 'group', 'aria-label': label }, h('p', { class: 'quiet' }, label), h('div', { class: 'checks' }, rs.map(box))) : null;
    fill(partnerBox, h('legend', { class: 'sr' }, 'Sparring partners'), h('div', { class: 'row pick' }, set('All', true), set('None', false)),
      group(robot.name, self), group('Your robots', mine), group('Built-in robots', house));
    partnerFold.hidden = lesson === 'move' || lesson === 'push';
    partnersChanged();
  }
  function render() {
    setup.disabled = !!run || saving;
    const alone = needsPartner();
    // One button stands out: what comes next.
    const begin = (label: string, cls = '') => h('button', { type: 'button', class: `btn ${cls}`, disabled: alone, onclick: () => void start() }, icon('play'), label);
    const again = switching() && (gained || trained(work)) ? 'Start over with this brain' : null, old = over && robot.brain;
    const drop = gained || old ? h('button', { type: 'button', class: 'btn', onclick: () => void discard() }, old ? 'Back to the saved brain' : 'Discard') : null;
    fill(result, outcome && !run ? [outcome.text, outcome.newest ? h('button', { type: 'button', class: 'btn small', disabled: saving, onclick: keepNewest }, `Keep round ${outcome.newest.round} instead`) : null] : null);
    result.hidden = !outcome || !!run;
    fill(actions, run?.checking ? h('button', { type: 'button', class: 'btn main big', onclick: skip }, 'Skip the check')
      : run ? h('button', { type: 'button', class: 'btn main big', onclick: () => void stop() }, icon('stop'), 'Stop training')
      : gained ? [h('button', { type: 'button', class: 'btn main big', onclick: () => void keep() }, icon('check'), 'Save training'), begin(again ?? 'Continue'), drop]
      : again ? begin(again, 'main big')
      : ready ? [h('a', { class: 'btn main big', href: `#/arena/${encodeURIComponent(robot.id)}` }, icon('fight'), 'Go to the arena'), begin('Continue training')]
      : [begin(trained(work) ? 'Continue training' : 'Start training', 'main big'), drop],
      alone && !run ? h('p', { class: 'note' }, 'Choose at least one sparring partner first.') : null);
    if (saving) for (const b of actions.querySelectorAll('button')) b.disabled = true;
    drawTimeline();
    if (run?.checking) { now.textContent = 'Checking what it learned…'; pace.textContent = 'Test fights against the brain from before'; }
    if (run) return;
    counter.textContent = String(total);
    if (taught) { const [[drill, left]] = autoLeft(); drawCourse(drill, basics(left)); } else drawCourse();
    now.textContent = gained ? `${gained} new ${gained === 1 ? 'round' : 'rounds'}, not saved yet` : trained(work) ? '' : over && robot.brain ? 'A new brain, not trained yet. The saved one is untouched.' : robot.outdated ? untrainedNote(robot)! : 'Not trained yet';
    pace.textContent = '';
  }
  const lessonTip: Record<Lesson, string> = { auto: 'Moving, then pushing, then sparring. Best for a new robot.', move: 'Chase a mark around the ring.', push: 'Shove a heavy crate over the edge.', spar: 'Fight real robots.' };
  const lessons = segmented<Lesson>('Lesson', (['auto', 'move', 'push', 'spar'] as Lesson[]).map(l => ({ value: l, label: l === 'auto' ? 'Auto' : DRILL[l].name, icon: icon(LESSON_ICON[l]), tip: lessonTip[l] })),
    lesson, v => { lesson = v; nudged = false; liveDrill = v === 'auto' ? autoLeft()[0][0] : v; past = null; renderPartners(); startDemo(); render(); }, 'icons');
  lessonBox.append(lessons);
  setup.append(lessonBox, picker.el, partnerFold,
    segmented<Effort>('CPU usage', [
      { value: 'quiet', label: 'Low' }, { value: 'normal', label: 'Balanced' }, { value: 'full', label: 'High' },
    ], effort, v => { effort = v; localStorage.setItem(EFFORT_KEY, v); }));
  if (lesson !== 'auto') liveDrill = lesson;
  remember(work.theta);
  if (bad.length) stage.setActive(false); else { renderPartners(); applyView(); }

  return {
    title: `Train ${robot.name}`, nav: 'garage',
    el: h('div', { class: 'page training' }, head.el,
      bad.length ? h('div', { class: 'empty' }, h('h2', {}, 'Fix the robot before training it'), h('ul', {}, bad.map(b => h('li', {}, b))), h('a', { class: 'btn main', href: `#/build/${robot.id}` }, 'Open the workshop'))
        : h('div', { class: 'dojo' },
          h('div', { class: 'view' }, h('div', { class: 'screen' }, stage.el, viewOff, badge, h('div', { class: 'row watchbar' }, back, foeBox, viewBtn)), progress),
          h('section', { class: 'setup' }, h('div', { class: 'live' }, h('div', { class: 'tally' }, h('div', {}, counter, ' rounds trained'), now, pace), course, result, actions), setup))),
    dirty: () => gained > 0,
    async canLeave() {
      if (!gained) return true;
      const v = await ask('Save the training?', h('p', {}, `${robot.name} has learned something new that is not saved.`), [{ value: '', label: 'Stay here' }, { value: 'drop', label: 'Discard it' }, { value: 'save', label: 'Save', kind: 'main' }]);
      if (v === 'save') { await keep(true); return gained === 0; }
      return v === 'drop';
    },
    dispose() { closed = true; void stop(); endDemo(); chart.dispose(); floor.dispose(); disposeTree(mark); stage.dispose(); },
  };
}
