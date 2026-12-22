import type { Design, PartNode, PartType, Size, SlotName } from './design.ts';

type Slots = Partial<Record<SlotName, PartNode>>;
const p = (type: PartType, size: Size, slots?: Slots, axis?: 'pitch' | 'yaw'): PartNode => ({ type, size, ...(axis && { axis }), ...(slots && { slots }) });
const four = (n: PartNode): Slots => ({ fl: n, fr: n, bl: n, br: n });
const d = (size: Size, slots: Slots): Design => ({ root: p('core', size, slots) });

/** Three segments that bend up, sideways and up again. */
const spine = (end?: PartNode): PartNode => p('segment', 'm', { front: p('segment', 'm', { front: p('segment', 'm', end && { front: end }, 'pitch') }, 'yaw') }, 'pitch');
const pair = (a: SlotName, b: SlotName, n: PartNode): Slots => ({ [a]: n, [b]: n });

/** Built-in robots: starting points for players, sparring partners, and the field for balance tournaments. */
export const HOUSE: { id: string; name: string; blurb: string; design: Design }[] = [
  // Push
  { id: 'dozer', name: 'Dozer', blurb: 'Low, armoured and always coming.', design: d('m', { ...four(p('wheel', 'm')), front: p('armour', 'm'), back: p('armour', 's') }) },
  { id: 'crab', name: 'Crab', blurb: 'Four legs and a steel back.', design: d('m', { ...four(p('leg', 'm')), top: p('armour', 'l'), front: p('armour', 'm'), back: p('armour', 's') }) },
  { id: 'brick', name: 'Brick', blurb: 'As heavy as it gets. Come and move it.', design: d('l', { ...four(p('wheel', 's')), front: p('armour', 'm'), back: p('armour', 'm'), top: p('armour', 's') }) },
  { id: 'spider', name: 'Spider', blurb: 'Six legs. Can spare a few.', design: d('m', { ...four(p('leg', 'm')), ...pair('left', 'right', p('leg', 'm')), top: p('armour', 'm') }) },
  // Lift
  { id: 'tosser', name: 'Tosser', blurb: 'Drives in low and throws.', design: d('m', { ...four(p('wheel', 'm')), front: p('flipper', 'l'), top: p('armour', 'm') }) },
  { id: 'shovel', name: 'Shovel', blurb: 'Gets under you, then just keeps driving.', design: d('m', { ...four(p('wheel', 's')), front: p('wedge', 'm'), top: p('armour', 'm') }) },
  { id: 'centaur', name: 'Centaur', blurb: 'Wheels behind, legs in front, wedge first.', design: d('m', { ...pair('fl', 'fr', p('leg', 'm')), ...pair('bl', 'br', p('wheel', 'm')), front: p('wedge', 'l'), top: p('hammer', 's') }) },
  // Break
  { id: 'knocker', name: 'Knocker', blurb: 'Brings the hammer down.', design: d('m', { ...four(p('wheel', 'm')), top: p('hammer', 'l'), front: p('armour', 'm') }) },
  { id: 'boxer', name: 'Boxer', blurb: 'Two fists on a frame, and a good reach.', design: d('m', { ...four(p('wheel', 's')), front: p('frame', 's', pair('left', 'right', p('fist', 's'))), top: p('armour', 'm') }) },
  { id: 'whirly', name: 'Whirly', blurb: 'Needs a moment to spin up. Give it no moment.', design: d('m', { ...four(p('wheel', 'm')), front: p('spinner', 'l') }) },
  // The best of the random builds, see docs/balance.md
  { id: 'bully', name: 'Bully', blurb: 'Nose down, weight on the back wheels. The one to beat.', design: d('l', { front: p('wedge', 'm'), back: p('armour', 'l'), top: p('armour', 's'), ...pair('left', 'right', p('fist', 's')), ...pair('bl', 'br', p('wheel', 'l')) }) },
  { id: 'beetle', name: 'Beetle', blurb: 'Digs in with two hinged tails.', design: d('m', { front: p('wedge', 's'), back: p('fist', 'm'), top: p('segment', 's', undefined, 'yaw'), ...pair('fl', 'fr', p('skid', 'l')), ...pair('left', 'right', p('wheel', 'm')), ...pair('bl', 'br', p('segment', 'm', { top: p('frame', 'm') }, 'yaw')) }) },
  { id: 'twister', name: 'Twister', blurb: 'Two spinning arms on two legs.', design: d('m', { ...pair('bl', 'br', p('leg', 'm')), left: p('segment', 's', { right: p('frame', 'm', { left: p('spinner', 'l'), right: p('armour', 's') }) }, 'yaw'), right: p('segment', 's', { left: p('frame', 'm', { right: p('spinner', 'l'), left: p('armour', 's') }) }, 'yaw') }) },
  { id: 'mantis', name: 'Mantis', blurb: 'A fist between two spinning claws.', design: d('s', { front: p('fist', 'm'), fl: p('frame', 'm', { front: p('spinner', 's'), right: p('armour', 'm') }), fr: p('frame', 'm', { front: p('spinner', 's'), left: p('armour', 'm') }), ...pair('left', 'right', p('wheel', 'l')), ...pair('bl', 'br', p('skid', 'm')) }) },
  { id: 'tank', name: 'Tank', blurb: 'Steel shoulders, and a tail that pushes.', design: d('l', { back: p('segment', 'l', { front: p('leg', 'm') }, 'yaw'), top: p('frame', 'l'), ...pair('fl', 'fr', p('armour', 'l')), ...pair('left', 'right', p('wheel', 'l')) }) },
  // Something else
  { id: 'zippy', name: 'Zippy', blurb: 'Two big wheels, all speed.', design: d('s', { ...pair('left', 'right', p('wheel', 'l')), ...four(p('skid', 'l')), front: p('fist', 'l'), top: p('armour', 'm'), back: p('armour', 's') }) },
  { id: 'noodle', name: 'Noodle', blurb: 'A snake with a shovel for a head.', design: d('s', { front: spine(p('wedge', 'm')), back: spine(), top: p('armour', 's') }) },
];
