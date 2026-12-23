import { CircleGeometry, DynamicDrawUsage, InstancedMesh, MeshBasicMaterial, Object3D, Vector3 } from 'three';
import type { Outcome } from '../core/arena.ts';
import { type Design, PARTS, walk } from '../core/design.ts';
import type { Match } from '../core/match.ts';
import { CONTROL_DT } from '../core/rules.ts';
import type { MatchRecord } from '../store/index.ts';
import { Cushions } from './cushions.ts';
import { fill, h, segmented } from './dom.ts';
import { paintPair, resultText } from './robot-info.ts';
import { bump, cheer, clack, crack, drum, setSound, soundOn, wreck } from './sound.ts';
import { Dohyo, reducedMotion, RobotMeshes, Stage } from './stage.ts';

/** How long to keep filming after the result, so the fall is visible. */
const AFTER = 1.5;
/** Length of the closing slow motion in replays, in fight seconds. */
const FINISH = 1;
const SLOW = .25;
const COUNTDOWN: [number, string][] = [[1, 'Bow'], [1.9, 'Ready'], [2.5, 'Fight!']];
/** How much lower a winner's Elo must be to count as an upset. */
const UPSET = 100;
type View = 'ring' | 'follow' | 'top';
/** Remembered between fights, until the page is closed. */
let lastView: View = 'ring', slowFinish = true;

export interface BoutOptions {
  /** The bout takes this over and disposes it. */
  match: Match;
  seed: number;
  result: Pick<MatchRecord, 'winner' | 'reason' | 'time'>;
  names: [string, string];
  ids: [string, string];
  designs: [Design, Design];
  /** Elo before the fight, unless it is a friendly. */
  elos?: [number, number];
  replay: boolean;
  /** What the result panel offers besides the outcome. */
  panel(again: HTMLButtonElement): (Node | null)[];
}

/** Footprints: a short dotted trail each robot leaves on the clay. */
class Trail {
  readonly mesh: InstancedMesh;
  private pts: { x: number; y: number }[] = [];
  private o = new Object3D();
  constructor(paint: string) {
    this.mesh = new InstancedMesh(new CircleGeometry(.0095, 12), new MeshBasicMaterial({ color: paint, transparent: true, opacity: .5, depthWrite: false }), 46);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage); this.mesh.frustumCulled = false; this.mesh.count = 0;
  }
  add(x: number, y: number) {
    const last = this.pts.at(-1);
    if (last && Math.hypot(last.x - x, last.y - y) < .032) return;
    this.pts.push({ x, y }); if (this.pts.length > 46) this.pts.shift();
    this.mesh.count = this.pts.length;
    this.pts.forEach((p, i) => { this.o.position.set(p.x, p.y, .0024); this.o.scale.setScalar(.25 + .75 * (i + 1) / this.pts.length); this.o.updateMatrix(); this.mesh.setMatrixAt(i, this.o.matrix); });
    this.mesh.instanceMatrix.needsUpdate = true;
  }
  clear() { this.pts = []; this.mesh.count = 0; }
  dispose() { this.mesh.geometry.dispose(); (this.mesh.material as MeshBasicMaterial).dispose(); this.mesh.dispose(); this.mesh.removeFromParent(); }
}

/** Shows a fight whose result is already known: live after it was settled, or again later. */
export function showBout(o: BoutOptions): { el: HTMLElement; focus(): void; dispose(): void } {
  const { match: m, names, result } = o, rules = m.arena.rules, paints = paintPair(...o.ids), R = rules.ringRadius;
  const stage = new Stage(`${names[0]} fights ${names[1]}`, { far: 4.5 }), floor = new Dohyo(R), bots = new RobotMeshes(m.arena, paints), trails = paints.map(p => new Trail(p)), cushions = new Cushions(R);
  stage.scene.add(floor.group, bots.group, ...trails.map(t => t.mesh), cushions.mesh);
  const HOME = { pos: new Vector3(0, -2.35, 1.36), at: new Vector3(0, 0, -.08) }, ABOVE = { pos: new Vector3(0, -.03, 3.6), at: new Vector3() };
  stage.camera.position.copy(HOME.pos); stage.controls.target.copy(HOME.at);

  let replay = o.replay, speed = 1, paused = false, intro = 0, clock = 0, after = 0, over = false, view = lastView, moving = view !== 'ring';

  // ---- camera
  const wantPos = HOME.pos.clone(), wantAt = HOME.at.clone(), dir = new Vector3();
  function aim(dt: number) {
    if (!moving) return;
    const calm = reducedMotion();
    if (view === 'follow') {
      const a = m.arena.pose(0), b = m.arena.pose(1), gap = Math.hypot(a.x - b.x, a.y - b.y);
      if (Number.isFinite(gap)) {
        const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2, far = Math.max(1.35, Math.min(3, 1.05 + gap * 1.5)), was = wantPos.distanceTo(wantAt);
        // Without motion the picture holds still and is only re-framed when the robots are about to leave it.
        if (!calm || Math.hypot(x - wantAt.x, y - wantAt.y) > .3 || Math.abs(far / was - 1) > .4) {
          dir.set(0, -.86, .51);
          wantAt.set(x, y, 0); wantPos.copy(dir).multiplyScalar(far).add(wantAt);
        }
      }
    } else { const v = view === 'ring' ? HOME : ABOVE; wantPos.copy(v.pos); wantAt.copy(v.at); }
    const k = calm ? 1 : 1 - Math.exp(-dt * 3.5);
    stage.camera.position.lerp(wantPos, k); stage.controls.target.lerp(wantAt, k);
    if (view === 'ring' && stage.camera.position.distanceTo(wantPos) < .01) { moving = false; stage.controls.enabled = true; }
  }
  function setView(v: View) { view = lastView = v; moving = true; stage.controls.enabled = false; }
  stage.controls.enabled = !moving;

  // ---- name tags
  const tags = names.map((n, i) => h('span', { class: 'tag', 'aria-hidden': 'true', style: `--paint:${paints[i]}` }, n)), cores = [0, 1].map(i => bots.parts.find(p => p.path === '' && p.side === i)!);
  stage.el.append(...tags);
  const top = new Vector3();
  let sizes: number[] | null = null;
  function placeTags() {
    sizes ??= tags.map(t => t.offsetWidth);
    const at = cores.map((c, i) => {
      let z = -Infinity; for (const p of bots.parts) if (p.side === i && !p.off) z = Math.max(z, p.mesh.position.z);
      return stage.project(top.set(c.mesh.position.x, c.mesh.position.y, z + .1));
    });
    const [a, b] = at;
    if (a && b && Math.abs(a.y - b.y) < 26) {
      const lack = (sizes[0] + sizes[1]) / 2 + 6 - Math.abs(a.x - b.x);
      if (lack > 0) { const s = a.x <= b.x ? 1 : -1; a.x -= s * lack / 2; b.x += s * lack / 2; }
    }
    tags.forEach((t, i) => { const p = at[i]; t.hidden = !p || !Number.isFinite(p.x + p.y); if (p) t.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, -100%)`; });
  }

  // ---- lost parts
  const lost = names.map(() => h('small', { class: 'lost', role: 'status' }));
  let told: unknown = null;
  /** Lists what each robot has lost so far, with everything that went with it. Touches the page only when that changes. */
  function tellLosses() {
    const { breaks } = m.arena, now = breaks.map(b => `${b.side}${b.path}`).join();
    if (now === told) return;
    told = now;
    lost.forEach((el, i) => {
      const count = new Map<string, number>();
      walk(o.designs[i], (n, path) => { if (breaks.some(b => b.side === i && (path === b.path || path.startsWith(`${b.path}.`)))) { const l = PARTS[n.type].label.toLowerCase(); count.set(l, (count.get(l) ?? 0) + 1); } });
      const text = [...count].map(([l, n]) => (n > 1 ? `${l} ×${n}` : l)).join(', ');
      if (text) fill(el, h('span', { class: 'sr' }, `${names[i]}. `), `Lost: ${text}`); else fill(el);
    });
  }

  // ---- body condition
  const hulls = names.map(n => h('i', {})), hullBars = names.map((n, i) => h('div', { class: 'bar', role: 'meter', 'aria-label': `Body of ${n}`, 'aria-valuemin': 0, 'aria-valuemax': 100 }, hulls[i])), left = [-1, -1];
  function tellBodies() {
    for (const i of [0, 1] as const) {
      // Rounded up, so only a wreck shows nothing left.
      const now = Math.ceil(100 * (1 - m.arena.wear(i, '')));
      if (now === left[i]) continue;
      left[i] = now; hulls[i].style.width = `${now}%`;
      hullBars[i].setAttribute('aria-valuenow', String(now)); hullBars[i].setAttribute('aria-valuetext', `${now}% left`); hullBars[i].classList.toggle('low', now <= 25);
    }
  }

  // ---- playing
  const call = h('p', { class: 'call', role: 'status' }), time = h('b', { class: 'clock' }), hint = h('small', {}), end = h('div', { class: 'result' });
  const pause = h('button', { type: 'button', class: 'btn pause', 'aria-keyshortcuts': 'Space', title: 'Space bar', onclick: () => setPaused(!paused) });
  function setPaused(p: boolean) { paused = p; pause.textContent = p ? 'Play' : 'Pause'; }
  const skip = h('button', { type: 'button', class: 'btn', onclick: () => { setPaused(false); intro = Infinity; quiet = true; while (!step()) { /* run to the end */ } quiet = false; finish(); } }, 'Skip to the result');
  const finishBox = h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: slowFinish, onchange: (e: Event) => { slowFinish = (e.target as HTMLInputElement).checked; } }), 'Slow down the finish');
  const note = h('p', { class: 'quiet' }, 'This is a replay. No Elo changes.');
  const playback = h('div', { class: 'row' }, pause, segmented('Speed', [{ value: '0.25', label: '0.25x' }, { value: '1', label: '1x' }, { value: '2', label: '2x' }, { value: '4', label: '4x' }], '1', v => { speed = +v; }, 'hide-legend'), skip, finishBox);
  const sound = h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: soundOn(), onchange: (e: Event) => setSound((e.target as HTMLInputElement).checked) }), 'Sound');
  const camera = segmented('Camera', [{ value: 'ring', label: 'Ring' }, { value: 'follow', label: 'Follow' }, { value: 'top', label: 'Top' }], view, setView, 'inline');

  const upset = result.winner !== null && !!o.elos && o.elos[1 - result.winner] - o.elos[result.winner] >= UPSET;
  let quiet = false, gap = 0, closing = 0, rest = 0;
  /** The sound of robots running into each other. */
  function listen() {
    const a = m.arena.pose(0), b = m.arena.pose(1), now = Math.hypot(a.x - b.x, a.y - b.y), speed = gap ? (gap - now) / CONTROL_DT : 0, hit = closing - speed;
    gap = now; closing = speed; rest -= CONTROL_DT;
    if (!quiet && hit > .35 && now < .5 && rest <= 0) { rest = .2; bump(Math.min(1, (hit - .35) / 1.2)); }
  }
  /** The crowd reacts the moment it is decided. */
  function ending(out: Outcome) {
    if (out.reason === 'ring-out' || out.reason === 'destroyed') cushions.throw(upset ? 40 : 8, reducedMotion());
    if (out.reason === 'ring-out') drum(.9); else if (out.reason === 'destroyed') wreck();
    if (out.reason !== 'glitch') cheer(upset);
  }
  function announce(text: string) { if (call.textContent === text) return; call.textContent = text; if (text === COUNTDOWN[2][1]) drum(); else clack(); }

  /** One physics tick. True once the fall has played out. */
  function step(): boolean {
    const out = m.arena.outcome;
    if (out && (out.reason === 'glitch' || (after += CONTROL_DT) > AFTER)) return true;
    const broken = m.arena.breaks.length;
    m.step(); bots.capture(); listen();
    if (!quiet && m.arena.breaks.length > broken) crack();
    if (!out && m.arena.outcome) ending(m.arena.outcome);
    trails.forEach((t, i) => { const p = m.arena.pose(i as 0 | 1); if (p.z > 0 && p.r < R) t.add(p.x, p.y); });
    return false;
  }
  function rate(): number {
    const t = m.arena.time, near = m.arena.outcome ? after < .35 : t > result.time - FINISH;
    return replay && slowFinish && near ? Math.min(speed, SLOW) : speed;
  }
  stage.onframe = dt => {
    if (paused) { /* hold everything but the camera */ } else if (intro < COUNTDOWN[2][0]) {
      // Nobody moves until the last call is gone, so it never covers the opening.
      intro += dt;
      announce((COUNTDOWN.find(c => intro < c[0]) ?? COUNTDOWN[2])[1]);
    } else if (!over) {
      if (call.textContent) call.textContent = '';
      clock += dt * rate();
      while (!over && clock >= CONTROL_DT) { clock -= CONTROL_DT; if (step()) finish(); }
    }
    if (!paused) { cushions.move(dt); if (over) bots.fall(dt); }
    bots.draw(over ? 1 : clock / CONTROL_DT);
    floor.set(m.arena.radius()); tellLosses(); tellBodies();
    aim(dt); stage.camera.updateMatrixWorld(); placeTags();
    time.textContent = String(Math.max(0, Math.ceil(rules.timeLimit - (m.arena.outcome?.time ?? m.arena.time))));
    hint.textContent = m.arena.radius() < R ? 'The ring is shrinking' : 'seconds left';
  };
  function finish() {
    if (over) return;
    over = true; bots.draw(1); call.textContent = '';
    const got = m.arena.outcome, differs = !got || got.winner !== result.winner || got.reason !== result.reason || Math.abs(got.time - result.time) > 1e-6;
    playback.hidden = true; stage.shift(.15);
    const again = h('button', { type: 'button', class: 'btn', onclick: () => restart() }, 'Watch again');
    fill(end, h('h2', {}, result.winner === null ? (result.reason === 'glitch' ? 'No result' : 'A draw') : `${names[result.winner]} wins`), h('p', {}, resultText(result, names)),
      upset ? h('p', { class: 'upset' }, 'An upset! The crowd throws its cushions.') : null,
      differs ? h('p', { class: 'note', role: 'alert' }, `This replay went differently from the real fight${got && got.winner !== null ? `: here ${names[got.winner]} won after ${got.time.toFixed(1)} seconds` : ''}. The game's physics have changed since then. The original result still counts.`) : null,
      o.panel(again));
    end.querySelector<HTMLElement>('.btn')?.focus({ preventScroll: true });
  }
  function restart() {
    m.reset(o.seed); cushions.clear(); gap = closing = 0;
    replay = true; intro = COUNTDOWN[1][0]; clock = after = 0; over = false;
    bots.capture(); bots.capture(); trails.forEach(t => t.clear());
    fill(end); playback.hidden = false; finishBox.hidden = note.hidden = false; stage.shift(0); setPaused(false);
    pause.focus({ preventScroll: true });
  }
  function onkey(e: KeyboardEvent) {
    // A focused button or link keeps its own use of the space bar.
    if (e.key !== ' ' || over || e.repeat || (e.target as Element | null)?.closest('button, a, select, textarea, dialog, input[type=checkbox]')) return;
    e.preventDefault(); setPaused(!paused);
  }
  addEventListener('keydown', onkey);
  setPaused(false); finishBox.hidden = note.hidden = !replay;

  const plate = (i: 0 | 1) => h('div', { class: 'side' }, h('span', { class: 'plate', style: `--paint:${paints[i]}` }, names[i]), rules.bodyTough === null ? null : h('div', { class: 'hull' }, h('span', { 'aria-hidden': 'true' }, 'Body'), hullBars[i]), lost[i]);
  return {
    el: h('div', {}, h('h1', { class: 'sr' }, `${names[0]} against ${names[1]}`),
      h('div', { class: 'bout' }, stage.el, h('div', { class: 'scorebar' }, plate(0), h('div', { class: 'timer' }, time, hint), plate(1)), call, end),
      h('div', { class: 'row controls' }, playback, camera, sound), note),
    focus() { pause.focus({ preventScroll: true }); },
    dispose() { removeEventListener('keydown', onkey); bots.dispose(); cushions.dispose(); trails.forEach(t => t.dispose()); m.dispose(); floor.dispose(); stage.dispose(); },
  };
}
