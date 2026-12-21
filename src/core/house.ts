import type { Design, PartNode, PartType, Size, SlotName } from './design.ts';

type Slots = Partial<Record<SlotName, PartNode>>;
const p = (type: PartType, size: Size, slots?: Slots, axis?: 'pitch' | 'yaw'): PartNode => ({ type, size, ...(axis && { axis }), ...(slots && { slots }) });
const four = (n: PartNode): Slots => ({ fl: n, fr: n, bl: n, br: n });
const d = (size: Size, slots: Slots): Design => ({ root: p('core', size, slots) });

/** Built-in robots: starting points for players, sparring partners, and the field for balance tournaments. */
export const HOUSE: { id: string; name: string; blurb: string; design: Design }[] = [
  { id: 'dozer', name: 'Dozer', blurb: 'Four wheels and a wedge. Simple and mean.', design: d('m', { ...four(p('wheel', 's')), front: p('wedge', 'm'), top: p('weight', 's') }) },
  { id: 'zippy', name: 'Zippy', blurb: 'Two big wheels, all speed.', design: d('s', { fl: p('wheel', 'l'), fr: p('wheel', 'l'), bl: p('skid', 'l'), br: p('skid', 'l'), front: p('plate', 'm') }) },
  { id: 'brick', name: 'Brick', blurb: 'As heavy as the budget allows. Come and move it.', design: d('l', { fl: p('wheel', 's'), fr: p('wheel', 's'), bl: p('skid', 'm'), br: p('skid', 'm'), front: p('plate', 'l'), back: p('weight', 'l'), top: p('weight', 'l') }) },
  { id: 'crab', name: 'Crab', blurb: 'Four legs, wide stance.', design: d('m', { ...four(p('leg', 'm')), top: p('weight', 'm') }) },
  { id: 'spider', name: 'Spider', blurb: 'Six small legs.', design: d('m', { ...four(p('leg', 's')), front: p('leg', 's'), back: p('leg', 's') }) },
  { id: 'tosser', name: 'Tosser', blurb: 'Drives in low and flips.', design: d('m', { fl: p('wheel', 'm'), fr: p('wheel', 'm'), bl: p('wheel', 'm'), br: p('wheel', 'm'), front: p('flipper', 'l') }) },
  { id: 'whirly', name: 'Whirly', blurb: 'A spinning bar with wheels attached.', design: d('m', { fl: p('wheel', 'm'), fr: p('wheel', 'm'), bl: p('wheel', 'm'), br: p('wheel', 'm'), front: p('spinner', 'm') }) },
  { id: 'noodle', name: 'Noodle', blurb: 'A snake. Hard to push out all at once.', design: d('s', { front: p('segment', 's', { front: p('segment', 's', { front: p('segment', 's', undefined, 'pitch') }, 'yaw') }, 'pitch'), back: p('segment', 's', { front: p('segment', 's', { front: p('segment', 's', undefined, 'pitch') }, 'yaw') }, 'pitch'), top: p('weight', 's') }) },
  { id: 'centaur', name: 'Centaur', blurb: 'Legs in front, wheels behind.', design: d('m', { fl: p('leg', 'm'), fr: p('leg', 'm'), bl: p('wheel', 'm'), br: p('wheel', 'm'), front: p('wedge', 's') }) },
  { id: 'bulldog', name: 'Bulldog', blurb: 'Two strong front legs and a flipper.', design: d('m', { fl: p('leg', 'l'), fr: p('leg', 'l'), bl: p('skid', 'l'), br: p('skid', 'l'), front: p('flipper', 'm') }) },
];
