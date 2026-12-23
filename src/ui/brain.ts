import { BIG_ROUNDS, BRAINS, type BrainKind, brainKind, storedNet } from '../core/brains.ts';
import type { Design } from '../core/design.ts';
import { type Net, NET_LIMITS, paramCount, STANDARD_NET } from '../core/policy.ts';
import { netFault } from '../store/transfer.ts';
import type { RobotRecord } from '../store/types.ts';
import { fill, h, segmented } from './dom.ts';
import { motorsOf } from './robot-info.ts';
import { popMenu } from './widgets.ts';

export const BRAIN_NAME: Record<BrainKind, string> = { standard: 'Standard', big: 'Big', custom: 'Custom' };
const layersText = ({ hidden }: Readonly<Net>) => (hidden.length ? `${hidden.join(' + ')} units` : 'None');
const number = (n: number) => n.toLocaleString('en');

let tags = 0;
/** Which kind of brain a robot has. Pressing it shows the network. */
export function brainTag(robot: string, design: Design, net?: Readonly<Net> | null): HTMLElement {
  const shape = net ?? STANDARD_NET, kind = BRAIN_NAME[brainKind(shape)], row = (k: string, v: string) => h('div', {}, h('dt', {}, k), h('dd', {}, v));
  const button = h('button', { type: 'button', class: 'brain-tag', 'aria-label': `${kind} brain of ${robot}, show its network` }, kind);
  const info = popMenu(`brain-${++tags}`, button, h('p', {}, h('b', {}, `${kind} brain`)), h('dl', { class: 'net' }, row('Hidden layers', layersText(shape)), shape.hidden.length ? row('Layer type', shape.activation) : null,
    row('Memory', shape.memory ? `${shape.memory} ${shape.memory === 1 ? 'value' : 'values'}` : 'None'), row('Weights', number(paramCount(motorsOf(design).length, shape)))));
  return h('span', { class: 'brain' }, button, info);
}

/** Shows a robot's brain anew in the heading of its page, after it was saved. */
export function retag(head: HTMLElement, r: Pick<RobotRecord, 'name' | 'design' | 'brain'>) { head.querySelector('.brain')?.replaceWith(brainTag(r.name, r.design, r.brain?.net)); }

export interface BrainPicker {
  el: HTMLElement;
  set(net?: Net): void;
  /** The chosen shape, undefined for the standard one. If it can't be used this says why next to the field, and returns null. */
  read(): { net: Net | undefined } | null;
}
/** Chooses the shape of a brain for a robot with `motors` motors. `onchange` hears about every choice that can be used. */
export function brainPicker(motors: number, first: Net | undefined, onchange: (net: Net | undefined) => void): BrainPicker {
  const el = h('div', { class: 'brain-pick' }), L = NET_LIMITS;
  let kind: BrainKind, units: number[], relu: boolean, memory: number, fields: HTMLInputElement[] = [], told = '', draft: Net | null = null;
  const hint = h('p', { class: 'hint' }, `Bigger brains need far more training, above all in sparring: plan for ${number(BIG_ROUNDS)} rounds or more.`);
  const size = h('p', { class: 'quiet', 'data-testid': 'weights' }), wrong = h('p', { class: 'field-error', role: 'alert', id: 'net-error' }), layers = h('div', { class: 'layers' });
  const shape = (): Net => (kind === 'custom' ? { hidden: [...units], activation: relu ? 'relu' : 'tanh', memory } : { ...BRAINS[kind], hidden: [...BRAINS[kind].hidden] });
  function load(net: Readonly<Net>) { units = [...net.hidden]; relu = net.activation === 'relu'; memory = net.memory; }
  /** The first field with something that is no number in its range. */
  const badField = () => fields.find(f => !f.checkValidity());
  function weigh() {
    const n = badField() ? null : paramCount(motors, shape());
    size.textContent = n === null ? '' : `${number(n)} weights of at most ${number(L.weights)}.`;
    if (n !== null) hint.hidden = n <= paramCount(motors);
  }
  function check(): boolean {
    const f = badField(), problem = f ? `${f.dataset.name} must be a whole number from ${f.min} to ${f.max}.` : netFault(shape(), motors);
    for (const x of fields) { x.toggleAttribute('aria-invalid', false); if (x === f || (problem && !f)) x.setAttribute('aria-invalid', 'true'); }
    wrong.textContent = problem && !f ? `${problem} Use fewer or smaller layers.` : problem ?? '';
    return !problem;
  }
  /** Only news is passed on: a page that redraws when a field is left would swallow the click that left it. */
  function tell() { const s = JSON.stringify(shape()); if (s !== told) { told = s; onchange(storedNet(shape())); } }
  const changed = () => { weigh(); if (check()) tell(); };
  function field(name: string, label: string, value: number, min: number, max: number, put: (n: number) => void) {
    const i = h('input', { type: 'number', inputmode: 'numeric', min, max, step: 1, required: true, value, autocomplete: 'off', 'data-name': name, 'aria-describedby': 'net-error',
      oninput: () => { put(i.valueAsNumber); wrong.textContent = ''; i.removeAttribute('aria-invalid'); weigh(); if (!badField() && !netFault(shape(), motors)) tell(); }, onchange: changed });
    fields.push(i);
    return h('label', { class: 'field' }, label, i);
  }
  /** `focus`: which layer's field gets the keyboard, or -1 for the button that adds one. */
  function drawLayers(focus?: number) {
    fields = [];
    const more = h('button', { type: 'button', class: 'btn small', disabled: units.length >= L.layers, onclick: () => { units.push(units.at(-1) ?? 16); drawLayers(units.length - 1); changed(); } }, 'Add a layer');
    fill(layers, units.map((u, i) => h('div', { class: 'layer' }, field(`Layer ${i + 1}`, `Layer ${i + 1}: units`, u, 1, L.units, n => { units[i] = n; }),
      h('button', { type: 'button', class: 'btn small', 'aria-label': `Remove layer ${i + 1}`, onclick: () => { units.splice(i, 1); drawLayers(Math.min(i, units.length - 1)); changed(); } }, 'Remove'))),
      units.length ? null : h('p', { class: 'quiet' }, 'No hidden layers: a simple brain that only weighs what it senses.'), h('div', { class: 'row' }, more),
      units.length ? segmented('Layer type', [{ value: 'tanh', label: 'tanh', hint: 'Smooth. The usual.' }, { value: 'relu', label: 'relu', hint: 'With sharp bends.' }], relu ? 'relu' : 'tanh', v => { relu = v === 'relu'; changed(); }) : null,
      field('Memory', `Memory: values it passes to its next step, 0 to ${L.memory}`, memory, 0, L.memory, n => { memory = n; }));
    if (focus !== undefined) (focus < 0 ? more : fields[focus]).focus();
  }
  function draw() {
    const custom = h('div', { class: 'custom' }, h('p', { class: 'quiet' }, `Up to ${L.layers} layers with ${L.units} units each.`), layers, wrong);
    custom.hidden = kind !== 'custom';
    fields = []; wrong.textContent = '';
    if (kind === 'custom') drawLayers();
    weigh();
    fill(el, segmented<BrainKind>('Brain', [
      { value: 'standard', label: BRAIN_NAME.standard, hint: `One layer of ${STANDARD_NET.hidden[0]}. Good for most.` },
      { value: 'big', label: BRAIN_NAME.big, hint: `Two layers of ${BRAINS.big.hidden[0]}. Can learn more.` },
      { value: 'custom', label: BRAIN_NAME.custom, hint: 'Set the layers yourself.' },
    ], kind, v => {
      // Custom comes back as it was. The first time it starts from what was chosen before.
      if (kind === 'custom' && !badField()) draft = shape();
      if (v === 'custom') load(draft ?? shape());
      kind = v; draw(); el.querySelector<HTMLElement>(`input[value="${v}"]`)?.focus(); changed();
    }, 'cards thirds'), custom, size, hint);
  }
  function set(net?: Net) { kind = brainKind(net); load(net ?? STANDARD_NET); if (kind === 'custom') draft = shape(); told = JSON.stringify(shape()); draw(); }
  set(first);
  return { el, set, read() { if (check()) return { net: storedNet(shape()) }; (badField() ?? fields[0])?.focus(); return null; } };
}
