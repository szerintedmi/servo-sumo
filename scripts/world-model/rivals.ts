import { HOUSE } from '../../src/core/house.ts';
/** As in brain-size.ts --mixed: never met in training. From strong to weak, and each with another way to fight. */
export const HELD_OUT = ['twister', 'brick', 'beetle', 'boxer'];
export const KNOWN = HOUSE.map(h => h.id).filter(k => !HELD_OUT.includes(k));
