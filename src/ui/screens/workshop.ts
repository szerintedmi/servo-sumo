import { CanvasTexture, EdgesGeometry, LineBasicMaterial, LineSegments, Sprite, SpriteMaterial, SRGBColorSpace, Vector3 } from 'three';
import { Arena } from '../../core/arena.ts';
import { type Design, designStats, getNode, hasSlot, mirrorPath, type PartNode, PARTS, type PartType, setNode, type Size, type SlotName, validateDesign } from '../../core/design.ts';
import { slotPose } from '../../core/fit.ts';
import { loadPhysics } from '../../core/physics.ts';
import type { Brain } from '../../core/policy.ts';
import { trained } from '../../core/brains.ts';
import { RULES } from '../../core/rules.ts';
import { Elsewhere, store } from '../../store/index.ts';
import { refitBrain } from '../../store/transfer.ts';
import { retag } from '../brain.ts';
import { ask, fill, h, message, segmented, toast } from '../dom.ts';
import { icon } from '../icons.ts';
import { heading, partPicture } from '../portrait.ts';
import { massProblem, motorsOf, PAINT, paintOf, SIZE_NAME, slotName, toughness, untrainedNote } from '../robot-info.ts';
import { go, type Screen } from '../screen.ts';
import { Dohyo, RobotMeshes, Stage } from '../stage.ts';
import { tip } from '../tip.ts';
import { copyInstead, locked, missing, robotHeader, unusable } from '../widgets.ts';

const join = (path: string, slot: string) => (path ? `${path}.${slot}` : slot);
const parentOf = (path: string) => path.split('.').slice(0, -1).join('.');
const slotOf = (path: string) => path.split('.').at(-1) as SlotName;

/** Two slots that change together: "Front left + right". */
function bothNames(a: string, b: string): string {
  const [l, r] = /left/i.test(a) ? [a, b] : [b, a];
  return /left/i.test(l) ? `${l} + ${r.split(' ').at(-1)!.toLowerCase()}` : `${a} (both sides)`;
}

/** The sign on a free slot: a white disc with a plus. */
function plusSign(): CanvasTexture {
  const c = document.createElement('canvas'), g = c.getContext('2d')!;
  c.width = c.height = 64;
  g.fillStyle = '#fff'; g.beginPath(); g.arc(32, 32, 30, 0, 7); g.fill();
  g.lineWidth = 4; g.strokeStyle = '#20264f'; g.stroke();
  g.fillStyle = '#20264f'; g.fillRect(28, 15, 8, 34); g.fillRect(15, 28, 34, 8);
  const t = new CanvasTexture(c); t.colorSpace = SRGBColorSpace;
  return t;
}

export async function workshopScreen([id]: string[]): Promise<Screen> {
  const [mj, robot] = await Promise.all([loadPhysics(), store.robot(id)]);
  if (!robot || robot.owner !== 'me') throw missing();
  if (robot.unusable) throw unusable();
  if (robot.training) throw locked(robot);
  let saved = robot, design: Design = structuredClone(robot.design), selected: string = (['fl', 'front', 'top', 'back', 'left'] as SlotName[]).find(x => !robot.design.root.slots?.[x]) ?? 'top', mirror = true, history: Design[] = [];
  const paint = PAINT[paintOf(robot.id)];
  const changed = () => JSON.stringify(design) !== JSON.stringify(saved.design);

  // ---- 3D view
  const stage = new Stage('The robot. Drag to turn it, click a part or a plus to select it. The same choices are in the parts list.', { size: .8, near: .4, far: 2.4 });
  const floor = new Dohyo(RULES.ringRadius);
  stage.scene.add(floor.group);
  let arena: Arena | null = null, meshes: RobotMeshes | null = null, slots: Sprite[] = [], mass = 0;
  const plus = plusSign(), outlineMat = new LineBasicMaterial({ color: '#ffffff', depthTest: false, linewidth: 2 });
  let outline: LineSegments[] = [];
  function clearOutline() { for (const o of outline) { o.geometry.dispose(); o.removeFromParent(); } outline = []; }
  function clearSlots() { for (const s of slots) { s.material.dispose(); s.removeFromParent(); } slots = []; }

  function rebuild() {
    clearOutline(); clearSlots(); meshes?.dispose(); arena?.dispose();
    meshes = null; arena = null;
    arena = new Arena(mj, design, { kind: 'none' });
    arena.reset(1, 0);
    for (let i = 0; i < 50; i++) arena.step(null, null);
    mass = arena.mass();
    meshes = new RobotMeshes(arena, [paint, paint]);
    stage.scene.add(meshes.group);
    addSlots();
  }
  /** A round marker on every free slot, placed from the slot's pose on its settled parent. */
  function addSlots() {
    const X = arena!.data.xpos, R = arena!.data.xmat, bodies = arena!.model.geom_bodyid;
    for (const p of meshes!.parts) {
      if (arena!.geomName(p.geom).endsWith('|bracket')) continue;
      const n = getNode(design, p.path)!, b = bodies[p.geom] as number;
      for (const s of PARTS[n.type].slots) {
        if (n.slots?.[s]) continue;
        const { pos, yaw } = slotPose(n, s, p.path ? slotOf(p.path) : null), up = s === 'top' ? .03 : 0, out = s === 'top' ? 0 : .028, a = yaw * Math.PI / 180;
        const v = [pos[0] + out * Math.cos(a), pos[1] + out * Math.sin(a), pos[2] + up], r = 9 * b;
        const m = new Sprite(new SpriteMaterial({ map: plus, depthTest: false }));
        m.scale.setScalar(.034);
        m.position.set(...[0, 1, 2].map(i => X[3 * b + i] + R[r + 3 * i] * v[0] + R[r + 3 * i + 1] * v[1] + R[r + 3 * i + 2] * v[2]) as [number, number, number]);
        m.renderOrder = 2; m.userData.path = join(p.path, s);
        slots.push(m); stage.scene.add(m);
      }
    }
  }
  function highlight() {
    clearOutline();
    for (const p of meshes?.parts ?? []) {
      if (p.path !== selected) continue;
      const o = new LineSegments(new EdgesGeometry(p.mesh.geometry, 30), outlineMat);
      o.renderOrder = 1; p.mesh.add(o); outline.push(o);
    }
    for (const s of slots) { const on = s.userData.path === selected; s.material.color.set(on ? '#f0bd45' : '#ffffff'); s.scale.setScalar(on ? .055 : .034); }
  }
  rebuild();
  const face = heading(arena!), reach = Math.max(...meshes!.parts.map(p => p.p1.clone().setZ(0).length()), .15);
  const from = new Vector3(Math.cos(face - .7), Math.sin(face - .7), .62).multiplyScalar(Math.min(1.6, .42 + reach * 2.6));
  stage.look([from.x, from.y, from.z], [0, 0, .04]);
  let down = [0, 0];
  stage.canvas.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
  stage.canvas.addEventListener('pointerup', e => {
    if (Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
    const hit = stage.pick(e, slots) ?? stage.pick(e, [meshes!.group]);
    if (hit) select(hit.userData.path as string);
  });

  // ---- editing
  /** The design after an edit to a path and, when mirroring, to its twin on the other side if that has such a slot. */
  type Edit = (d: Design, path: string) => Design | null;
  function edited(path: string, fn: Edit): Design | null {
    const twin = mirror ? mirrorPath(path) : null, next = fn(design, path);
    return next && twin && hasSlot(next, twin) ? fn(next, twin) ?? next : next;
  }
  function edit(path: string, fn: Edit) { const next = edited(path, fn); if (next) apply(next, true); }
  function apply(next: Design, keep: boolean) {
    const before = design;
    try { design = next; rebuild(); } catch (e) { design = before; rebuild(); toast(`That part could not be added. ${message(e)}`, true); return; }
    if (keep) history.push(before);
    while (selected && !getNode(design, parentOf(selected))) selected = parentOf(selected);
    render();
  }
  const placing = (type: PartType): Edit => (d, p) => {
    const old = getNode(d, p);
    if (old?.type === type) return null;
    const n: PartNode = { type, size: old?.size ?? 'm' };
    if (type === 'segment') n.axis = 'pitch';
    return setNode(d, p, n);
  };
  const patch = (type: PartType, v: Partial<PartNode>) => edit(selected, (d, p) => {
    const n = getNode(d, p);
    return n?.type === type ? setNode(d, p, { ...n, ...v }) : null;
  });
  const removePart = () => edit(selected, (d, p) => (getNode(d, p) ? setNode(d, p, null) : null));
  function select(path: string) { selected = path; render(); }

  // ---- panels
  const tree = h('div', { class: 'tree' }), picker = h('section', { class: 'picker', 'aria-live': 'off' }), meters = h('div', { class: 'meters' }), verdict = h('div', { class: 'verdict', role: 'status' });
  const undo = h('button', { type: 'button', class: 'btn', onclick: () => { const d = history.pop(); if (d) apply(d, false); } }, icon('undo'), 'Undo');
  const save = h('button', { type: 'button', class: 'btn', onclick: () => void saveNow() }, 'Save robot');
  /** On to what the robot needs next: training after any change to its body, otherwise a fight. */
  const onward = h('button', { type: 'button', class: 'btn main', onclick: async () => {
    const to = needsTraining() ? 'train' : 'arena';
    if (changed()) await saveNow(true);
    if (!changed()) go(`#/${to}/${saved.id}`);
  } });
  /** The last save changed the body, and nothing has been trained since. */
  let altered = false;
  const needsTraining = () => altered || changed() || !saved.brain;
  const head = robotHeader(robot, 'build', { built: false, trained: trained(robot.brain) }, h('div', { class: 'row' }, undo, save, onward));
  /** Pictures of the parts in the robot's colour. They are kept, as the list is redrawn with every choice. */
  const pictures = new Map((Object.keys(PARTS) as PartType[]).filter(t => t !== 'core').map(t => {
    const img = h('img', { alt: '', width: 360, height: 280 });
    img.style.visibility = 'hidden';
    return [t, img] as const;
  }));
  void (async () => { for (const [t, img] of pictures) { img.src = await partPicture(t, paint); img.style.visibility = ''; } })().catch(e => console.warn('No pictures of the parts.', e));

  function treeOf(n: PartNode, path: string): HTMLElement {
    const row = (p: string, label: string, part: PartNode | undefined) => h('button', { type: 'button', 'data-path': p, 'aria-pressed': String(p === selected), class: part ? '' : 'free', onclick: () => select(p) },
      h('span', {}, label), h('b', {}, part ? PARTS[part.type].label : 'Empty'), part ? h('small', { title: SIZE_NAME[part.size] }, h('span', { 'aria-hidden': 'true' }, part.size.toUpperCase()), h('span', { class: 'sr' }, SIZE_NAME[part.size])) : null);
    return h('ul', {}, path === '' ? h('li', {}, row('', 'Middle', n)) : null, PARTS[n.type].slots.map(s => {
      const c = n.slots?.[s], p = join(path, s);
      return h('li', {}, row(p, slotName(s, n, path ? slotOf(path) : null), c), c && PARTS[c.type].slots.length ? treeOf(c, p) : null);
    }));
  }
  function renderPicker() {
    const n = getNode(design, selected), slot = selected ? slotOf(selected) : null;
    const twin = selected && mirror ? mirrorPath(selected) : null;
    const nameOf = (path: string) => slotName(slotOf(path), getNode(design, parentOf(path))!, parentOf(path) ? slotOf(parentOf(path)) : null);
    fill(picker,
      h('div', { class: 'row' }, h('h2', {}, !slot ? 'Middle' : twin && hasSlot(design, twin) ? bothNames(nameOf(selected), nameOf(twin)) : nameOf(selected)),
        slot && n ? h('button', { type: 'button', class: 'btn small danger', 'aria-label': `Remove ${PARTS[n.type].label.toLowerCase()}`, onclick: removePart }, 'Remove') : null),
      slot ? h('div', { class: 'parts', role: 'group', 'aria-label': 'Choose a part' }, [...pictures].map(([t, img]) => {
        const i = PARTS[t], size = n?.size ?? 'm', cost = i.cost[size], next = edited(selected, placing(t)), over = !!next && designStats(next).cost > RULES.budget;
        return h('button', { type: 'button', 'data-part': t, class: over ? 'over' : '', 'aria-pressed': String(n?.type === t), onclick: () => edit(selected, placing(t)), ...tip(`${i.blurb}${RULES.breakForce === null ? '' : ` ${toughness(t, size)[0].toUpperCase()}${toughness(t, size).slice(1)}.`}${over ? ' Over the budget.' : ''}`) },
          img, h('b', {}, i.label), h('span', { class: 'cost' }, `${cost} pts`));
      })) : null,
      n ? h('p', { class: 'about' }, PARTS[n.type].blurb) : h('p', { class: 'about quiet' }, 'Choose a part for this slot.'),
      n ? segmented('Size', (['s', 'm', 'l'] as Size[]).map(s => ({ value: s, label: SIZE_NAME[s], hint: `${PARTS[n.type].cost[s]} points` })), n.size, size => patch(n.type, { size }), 'hide-legend') : null,
      n?.type === 'segment' ? segmented('Bends', [{ value: 'pitch', label: 'Up and down' }, { value: 'yaw', label: 'Left and right' }], n.axis ?? 'pitch', axis => patch('segment', { axis })) : null);
  }
  function meter(label: string, value: number, max: number, unit = '', digits = 0) {
    const over = value > max + 1e-9;
    return h('div', { class: `meter ${over ? 'over' : ''}` }, h('span', {}, label), h('b', {}, `${value.toFixed(digits)} of ${max}${unit}`),
      h('div', { class: 'bar', role: 'meter', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': max, 'aria-valuenow': +value.toFixed(2) }, h('i', { style: `width:${Math.min(100, value / max * 100)}%` })));
  }
  /** What the edits mean for what the robot has learned. */
  function brainNote(b: Brain | null): string | null {
    if (!b) return saved.outdated ? untrainedNote(saved) : null;
    if (!changed()) return null;
    const ids = motorsOf(design).map(m => m.id), fresh = ids.filter(m => !b.motors.includes(m)).length;
    if (fresh === ids.length && ids.length) return 'All its motors are new, so it has to learn from scratch.';
    if (fresh) return `${fresh === 1 ? 'One motor is' : `${fresh} motors are`} new and untrained. It keeps the rest of what it learned, but train it again before a ranked fight.`;
    return 'It keeps what it learned, but its body has changed. A short training helps it adjust.';
  }
  function render() {
    // Rebuilding the lists would drop keyboard focus, so remember which control had it.
    const f = document.activeElement as HTMLElement | null, inside = f && (tree.contains(f) || picker.contains(f));
    const key = inside ? (f.dataset.path !== undefined ? `[data-path="${f.dataset.path}"]` : f.dataset.part ? `[data-part="${f.dataset.part}"]` : f instanceof HTMLInputElement ? `input[value="${f.value}"]` : `[data-path="${selected}"]`) : null;
    const scroll = picker.scrollTop;
    fill(tree, treeOf(design.root, ''));
    renderPicker();
    picker.scrollTop = scroll;
    if (key) (tree.querySelector<HTMLElement>(key) ?? picker.querySelector<HTMLElement>(key))?.focus({ preventScroll: true });
    highlight();
    const s = designStats(design), errs = [...validateDesign(design), massProblem(mass)].filter(e => e !== null), note = brainNote(saved.brain);
    fill(meters, meter('Points', s.cost, RULES.budget), meter('Mass', mass, RULES.maxMass, ' kg', 2), meter('Motors', s.motors, RULES.maxMotors), meter('Parts', s.parts, RULES.maxParts));
    verdict.className = `verdict ${errs.length ? 'bad' : 'good'}`;
    fill(verdict, h('b', {}, errs.length ? 'Not allowed in the ring yet' : 'Allowed in the ring'), errs.length ? h('ul', {}, errs.map(e => h('li', {}, e))) : null, note ? h('p', {}, note) : null);
    undo.disabled = !history.length;
    save.disabled = !changed();
    onward.disabled = errs.length > 0;
    fill(onward, icon(needsTraining() ? 'train' : 'fight'), changed() ? 'Save and train' : needsTraining() ? 'Go to training' : 'Go to the arena');
    head.way({ built: !errs.length, trained: trained(saved.brain) && !altered && !changed() });
  }
  async function saveNow(leaving = false) {
    save.disabled = true;
    let brain = saved.brain;
    try {
      // Fit the saved brain, not a previously fitted one, so undoing an edit also brings its training back.
      const now = await store.robot(saved.id);
      // If it was rebuilt elsewhere, that training belongs to the other build, and saving is about to be refused.
      if (now && JSON.stringify(now.design) === JSON.stringify(saved.design)) brain = now.brain;
      const note = brain && brainNote(brain);
      saved = await store.update(saved.id, { design, brain: brain && refitBrain(brain, design) }, { design: saved.design, brain, player: saved.player });
      history = []; altered = true; retag(head.el, saved);
      toast(`Saved ${saved.name}.${note ? ` ${note}` : ''}`);
    } catch (e) {
      try {
        const copy = e instanceof Elsewhere ? await copyInstead(e, { name: saved.name, design, brain: brain && refitBrain(brain, design) }) : null;
        if (copy) { saved = copy; history = []; if (!leaving) go(`#/build/${copy.id}`); } else if (!(e instanceof Elsewhere)) throw e;
      } catch (x) { toast(`Could not save. ${message(x)}`, true); }
    }
    render();
  }
  render();
  const mirrorBox = h('input', { type: 'checkbox', checked: true, onchange: () => { mirror = mirrorBox.checked; render(); } });

  return {
    title: `Build ${robot.name}`, nav: 'garage',
    el: h('div', { class: 'page workshop' }, head.el,
      h('div', { class: 'bench' },
        h('section', { class: 'list' }, h('h2', {}, 'Attachment slots'), h('label', { class: 'check' }, mirrorBox, 'Mirror left and right'), tree),
        h('div', { class: 'view' }, stage.el, h('div', { class: 'under' }, meters, verdict)),
        picker)),
    dirty: changed,
    async canLeave() {
      if (!changed()) return true;
      const v = await ask('Save your changes?', h('p', {}, `${saved.name} has changes you have not saved.`), [{ value: '', label: 'Stay here' }, { value: 'drop', label: 'Discard changes' }, { value: 'save', label: 'Save', kind: 'main' }]);
      if (v === 'save') { await saveNow(true); return !changed(); }
      return v === 'drop';
    },
    dispose() { clearOutline(); clearSlots(); plus.dispose(); outlineMat.dispose(); meshes?.dispose(); arena?.dispose(); floor.dispose(); stage.dispose(); meshes = null; arena = null; },
  };
}
