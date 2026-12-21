import { CylinderGeometry, Mesh, MeshStandardMaterial } from 'three';
import { Arena } from '../../core/arena.ts';
import { loadPhysics } from '../../core/physics.ts';
import { type Brain, Policy } from '../../core/policy.ts';
import { CONTROL_DT, RULES } from '../../core/rules.ts';
import { type Coaching, DEFAULT_COACHING, type Drill, type EsOptions, Trainer } from '../../core/training.ts';
import { browserPool } from '../../workers/browser-pool.ts';
import type { WorkerPool } from '../../workers/protocol.ts';
import { store } from '../../store/index.ts';
import { ScoreChart } from '../chart.ts';
import { ask, fill, h, message, segmented, toast } from '../dom.ts';
import { fighter, fittedBrain, newSeed, PAINT, paintOf, paintPair, problems } from '../robot-info.ts';
import type { Screen } from '../screen.ts';
import { Dohyo, disposeTree, RobotMeshes, Stage } from '../stage.ts';
import { missing, robotHeader } from '../widgets.ts';

type Lesson = Drill | 'auto';
type Effort = 'quiet' | 'normal' | 'full';
/** Auto spends this many rounds on each basic before it starts sparring. */
const AUTO_BASICS = 40;
const OPTIONS: Record<Drill, Partial<EsOptions>> = { move: {}, push: {}, spar: { episodes: 5, lr: .025 } };
const DRILL: Record<Drill, { name: string; doing: string }> = {
  move: { name: 'Move', doing: 'chasing the mark' }, push: { name: 'Push', doing: 'pushing a crate' }, spar: { name: 'Spar', doing: 'sparring' },
};
const SLIDERS: { key: keyof Coaching; label: string; low: string; high: string }[] = [
  { key: 'aggression', label: 'Aggression', low: 'Waits', high: 'Attacks' },
  { key: 'caution', label: 'Caution', low: 'Takes risks', high: 'Stays near the centre' },
  { key: 'balance', label: 'Balance', low: 'Tumbles freely', high: 'Stays upright' },
  { key: 'efficiency', label: 'Efficiency', low: 'Full power', high: 'Saves energy' },
];
const spare = Math.max(1, (navigator.hardwareConcurrency || 4) - 2);
const WORKERS: Record<Effort, number> = { quiet: Math.min(2, spare), normal: Math.max(1, Math.min(6, Math.round(spare / 2))), full: Math.min(12, spare) };
const EFFORT_KEY = 'servo-sumo-effort';

/** The newest brain, unless its running average has dropped well below the best one seen. */
function pickBrain(t: Trainer, smooth: number): Brain {
  return t.brain(smooth < t.best - Math.max(1, Math.abs(t.best) * .3) ? 'best' : 'latest');
}

export async function trainingScreen([id]: string[]): Promise<Screen> {
  const [mj, all] = await Promise.all([loadPhysics(), store.robots()]), found = all.find(r => r.id === id);
  if (!found || found.owner !== 'me') throw missing();
  let robot = found;
  const bad = problems(mj, robot.design), others = all.filter(r => r.id !== robot.id && !problems(mj, r.design).length);
  const trainedHouse = others.filter(r => r.owner === 'house' && r.brain);
  const partners = new Set((trainedHouse.length ? trainedHouse : others.filter(r => r.owner === 'house')).map(r => r.id));
  const coaching = { ...DEFAULT_COACHING };
  let lesson: Lesson = robot.brain ? 'spar' : 'auto', effort = (localStorage.getItem(EFFORT_KEY) ?? 'normal') as Effort;
  if (!(effort in WORKERS)) effort = 'normal';

  /** The brain being worked on. `gained` counts rounds that are not saved yet. */
  let work = fittedBrain(robot.design, robot.brain), gained = 0;
  let run: { stopped: boolean; pool: WorkerPool; trainer: Trainer | null; smooth: number; done: Promise<void> } | null = null, closed = false;

  // ---- live preview
  const stage = new Stage('Live view of the robot practising with what it has learned so far', { far: 4.5 });
  stage.look([0, -2.7, 1.75], [0, 0, -.05]);
  const floor = new Dohyo(RULES.ringRadius);
  const mark = new Mesh(new CylinderGeometry(.06, .06, .006, 32).rotateX(Math.PI / 2), new MeshStandardMaterial({ color: '#f0bd45' }));
  mark.receiveShadow = true;
  stage.scene.add(floor.group, mark);
  let demo: { arena: Arena; meshes: RobotMeshes; me: Policy; foe: Policy | null; drill: Drill; ended: number } | null = null, clock = 0, demoDrill: Drill = 'move';
  function endDemo() { demo?.meshes.dispose(); demo?.arena.dispose(); demo = null; }
  function startDemo() {
    endDemo();
    if (bad.length) return;
    const drill = demoDrill, pool = others.filter(r => partners.has(r.id)), foe = drill === 'spar' && pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
    const arena = new Arena(mj, robot.design, foe ? { kind: 'robot', design: foe.design } : drill === 'push' ? { kind: 'crate', mass: Math.random() < .5 ? 1.5 : 3 } : { kind: 'none' });
    demo = {
      arena, drill, ended: 0, me: new Policy(arena.motors[0].length, work.theta), foe: foe && new Policy(arena.motors[1].length, fittedBrain(foe.design, foe.brain).theta),
      meshes: new RobotMeshes(arena, foe ? paintPair(robot.id, foe.id) : [PAINT[paintOf(robot.id)], '#b98a4e']),
    };
    arena.reset(newSeed()); newMark(); demo.meshes.capture(); demo.meshes.capture();
    stage.scene.add(demo.meshes.group);
    mark.visible = !foe && drill !== 'push';
  }
  function newMark() { const a = Math.random() * 2 * Math.PI, r = .8 * RULES.ringRadius * Math.sqrt(Math.random()); demo!.arena.target = { x: r * Math.cos(a), y: r * Math.sin(a) }; }
  stage.onframe = dt => {
    if (!demo) return;
    clock += dt;
    while (clock >= CONTROL_DT) {
      clock -= CONTROL_DT;
      const { arena, me, foe } = demo;
      arena.step(me, foe); demo.meshes.capture();
      const p = arena.pose(0), t = arena.target;
      if (mark.visible && Math.hypot(p.x - t.x, p.y - t.y) < .14) newMark();
      if (arena.outcome?.reason === 'glitch' || (arena.outcome && (demo.ended += CONTROL_DT) > 1.2) || arena.time > 12) { startDemo(); if (!demo) return; }
    }
    floor.set(demo.arena.radius());
    mark.position.set(demo.arena.target.x, demo.arena.target.y, .004);
    demo.meshes.draw(clock / CONTROL_DT);
  };
  /** Shows the newest weights without interrupting what the robot is doing. */
  function refreshDemo(theta: Float32Array | number[]) { if (demo) demo.me.theta = theta.slice(); }

  // ---- training
  const chart = new ScoreChart();
  function start() {
    const plan: [Drill, number][] = lesson === 'auto' ? [['move', AUTO_BASICS], ['push', AUTO_BASICS], ['spar', Infinity]] : [[lesson, Infinity]];
    const sparring = all.filter(r => partners.has(r.id)).map(fighter);
    if (plan.some(p => p[0] === 'spar') && !sparring.length) { toast('Choose at least one sparring partner.', true); return; }
    let pool: WorkerPool;
    try { pool = browserPool(WORKERS[effort]); } catch (e) { toast(`Training could not start. ${message(e)}`, true); return; }
    const me: NonNullable<typeof run> = { stopped: false, pool, trainer: null, smooth: 0, done: Promise.resolve() };
    run = me;
    // Driven by the workers' replies rather than frames, so it carries on in a background tab.
    me.done = (async () => {
      try {
        for (const [drill, limit] of plan) {
          status(drill, 0, limit, null);
          await pool.setJob({ design: robot.design, motorIds: work.motors, drill, coaching: { ...coaching }, sparring: drill === 'spar' ? sparring : [] });
          if (me.stopped) break;
          demoDrill = drill; chart.clear(); startDemo();
          const t = me.trainer = new Trainer(pool, work, newSeed(), OPTIONS[drill]), base = gained;
          while (!me.stopped && t.generation < limit) {
            const from = performance.now(), p = await t.step();
            me.smooth = p.generation === 1 ? p.score : .85 * me.smooth + .15 * p.score;
            gained = base + p.generation;
            if (closed) return;
            chart.push(p.score, me.smooth); refreshDemo(t.theta);
            status(drill, p.generation, limit, (performance.now() - from) / 1000);
          }
          bank(me);
        }
      } catch (e) {
        bank(me);
        if (!me.stopped && !closed) toast(`Training stopped early. ${message(e)} What it learned so far is kept.`, true);
      } finally { pool.dispose(); if (run === me) run = null; if (!closed) render(); }
    })();
    render();
  }
  /** Moves what the running lesson has learned into `work`. */
  function bank(r: NonNullable<typeof run>) { if (r.trainer?.generation) work = pickBrain(r.trainer, r.smooth); r.trainer = null; if (!closed) refreshDemo(work.theta); }
  async function stop() { const r = run; if (!r) return; r.stopped = true; r.pool.dispose(); await r.done; }
  async function keep() {
    await stop();
    try {
      robot = await store.update(robot.id, { brain: work });
      toast(`Saved. ${robot.name} has trained for ${work.generations} rounds.`); gained = 0;
    } catch (e) { toast(`Could not save. ${message(e)}`, true); }
    render();
  }
  async function discard() {
    await stop();
    work = fittedBrain(robot.design, robot.brain); gained = 0;
    chart.clear(); refreshDemo(work.theta); render();
  }

  // ---- controls
  const now = h('p', { class: 'now' }), counter = h('b', { class: 'count', 'data-testid': 'rounds' }), pace = h('span', { class: 'quiet' }), actions = h('div', { class: 'row' });
  const lessonBox = h('div', {}), partnerBox = h('fieldset', { class: 'partners' }), setup = h('fieldset', { class: 'plain' });
  function status(drill: Drill, g: number, limit: number, secs: number | null) {
    now.textContent = lesson === 'auto' ? `Step ${['move', 'push', 'spar'].indexOf(drill) + 1} of 3: ${DRILL[drill].doing}${limit < Infinity ? `, round ${g} of ${limit}` : ', until you stop it'}` : `Now ${DRILL[drill].doing}`;
    counter.textContent = String(work.generations + (run?.trainer?.generation ?? 0));
    pace.textContent = secs === null ? 'Warming up…' : `${secs < 10 ? secs.toFixed(1) : Math.round(secs)} seconds per round`;
  }
  function renderPartners() {
    const box = (r: typeof all[0]) => h('label', { class: 'check' }, h('input', {
      type: 'checkbox', value: r.id, checked: partners.has(r.id), onchange: (e: Event) => { if ((e.target as HTMLInputElement).checked) partners.add(r.id); else partners.delete(r.id); if (!run && demoDrill === 'spar') startDemo(); },
    }), r.name, r.brain ? null : h('small', {}, 'untrained'));
    const mine = others.filter(r => r.owner === 'me');
    fill(partnerBox, h('legend', {}, 'Sparring partners'), h('div', { class: 'checks' }, others.filter(r => r.owner === 'house').map(box)), mine.length ? h('div', { class: 'checks own' }, mine.map(box)) : null);
    partnerBox.hidden = lesson === 'move' || lesson === 'push';
  }
  function render() {
    setup.disabled = !!run;
    fill(actions, run
      ? h('button', { type: 'button', class: 'btn main', onclick: () => void stop() }, 'Stop training')
      : h('button', { type: 'button', class: `btn ${gained ? '' : 'main'}`, onclick: start }, gained ? 'Train more' : 'Start training'),
      gained && !run ? [h('button', { type: 'button', class: 'btn main', onclick: () => void keep() }, 'Save training'), h('button', { type: 'button', class: 'btn', onclick: () => void discard() }, 'Discard')] : null);
    if (run) return;
    counter.textContent = String(work.generations);
    now.textContent = gained ? `${gained} new ${gained === 1 ? 'round' : 'rounds'}, not saved yet` : work.generations ? 'Showing what it knows so far' : 'It knows nothing yet, so it just stands there';
    pace.textContent = '';
  }
  lessonBox.append(segmented<Lesson>('Lesson', [
    { value: 'auto', label: 'Auto', hint: 'Moving, then pushing, then sparring. Best for a new robot.' },
    { value: 'move', label: 'Move', hint: 'Chase a mark around the ring.' },
    { value: 'push', label: 'Push', hint: 'Shove a heavy crate over the edge.' },
    { value: 'spar', label: 'Spar', hint: 'Fight real robots.' },
  ], lesson, v => { lesson = v; demoDrill = v === 'auto' ? 'move' : v; renderPartners(); startDemo(); }, 'cards'));
  setup.append(lessonBox, partnerBox,
    h('fieldset', { class: 'sliders' }, h('legend', {}, 'Coaching'), SLIDERS.map(s => {
      const inp = h('input', { type: 'range', min: 0, max: 100, step: 5, value: String(coaching[s.key] * 100), 'aria-describedby': `ends-${s.key}` });
      const sync = () => { coaching[s.key] = +inp.value / 100; inp.style.setProperty('--at', `${inp.value}%`); };
      inp.addEventListener('input', sync); sync();
      return h('label', {}, h('b', {}, s.label), inp, h('span', { class: 'ends', id: `ends-${s.key}` }, h('small', {}, s.low), h('small', {}, s.high)));
    })),
    segmented<Effort>('Computer effort', [
      { value: 'quiet', label: 'Quiet' }, { value: 'normal', label: 'Normal' }, { value: 'full', label: 'Full' },
    ], effort, v => { effort = v; localStorage.setItem(EFFORT_KEY, v); }));
  renderPartners(); render();
  if (lesson !== 'auto') demoDrill = lesson;
  startDemo();

  return {
    title: `Train ${robot.name}`, nav: 'garage',
    el: h('div', { class: 'page training' }, robotHeader(robot, 'train'),
      bad.length ? h('div', { class: 'empty' }, h('h2', {}, 'Fix the robot before training it'), h('ul', {}, bad.map(b => h('li', {}, b))), h('a', { class: 'btn main', href: `#/build/${robot.id}` }, 'Open the workshop'))
        : h('div', { class: 'dojo' }, h('section', { class: 'setup' }, setup),
          h('div', { class: 'view' }, stage.el, h('div', { class: 'live' }, h('div', { class: 'tally' }, h('div', {}, counter, ' rounds trained'), now, pace), actions), h('h2', {}, 'Score'), chart.el))),
    dirty: () => gained > 0,
    async canLeave() {
      if (!gained) return true;
      const v = await ask('Save the training?', h('p', {}, `${robot.name} has learned something new that is not saved.`), [{ value: '', label: 'Stay here' }, { value: 'drop', label: 'Discard it' }, { value: 'save', label: 'Save', kind: 'main' }]);
      if (v === 'save') { await keep(); return gained === 0; }
      return v === 'drop';
    },
    dispose() { closed = true; void stop(); endDemo(); chart.dispose(); floor.dispose(); disposeTree(mark); stage.dispose(); },
  };
}
