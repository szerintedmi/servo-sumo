import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Design, PartNode } from '../src/core/design.ts';
import * as fitting from '../src/core/fit.ts';
import { HOUSE } from '../src/core/house.ts';
import { robotXml } from '../src/core/mjcf.ts';
import { newBrain } from '../src/core/policy.ts';
import { importRobot } from '../src/store/transfer.ts';

vi.mock('../src/core/fit.ts', { spy: true });
beforeEach(() => { vi.mocked(fitting.fit).mockClear(); });

const file = (design: Design) => JSON.stringify({ format: 'servo-sumo-robot', version: 1, name: 'Big', design, brain: null });
/** A core with nine frames, which carry `n` parts between them. */
function loaded(n: number, part: PartNode): Design {
  const frames = (['front', 'back', 'top', 'fl', 'fr', 'left', 'right', 'bl', 'br'] as const).map(s => [s, {
    type: 'frame', size: 's', slots: Object.fromEntries((['front', 'left', 'right', 'top'] as const).flatMap(k => (n-- > 0 ? [[k, part]] : []))),
  }]);
  return { root: { type: 'core', size: 'l', slots: Object.fromEntries(frames) } };
}

describe('importRobot', () => {
  it('refuses too many parts without fitting them together', () => {
    expect(() => importRobot(file(loaded(31, { type: 'wheel', size: 's' })))).toThrow(/41 parts/);
    expect(() => importRobot(file(loaded(31, { type: 'skid', size: 's' })))).toThrow(/41 parts/);
    expect(fitting.fit).not.toHaveBeenCalled();
  });
  it('refuses damaged files, and says why', () => {
    const { design } = HOUSE.find(h => h.id === 'spider')!, brain = newBrain(robotXml(design, 'a').motors, 1), theta = [...brain.theta];
    const robot = { format: 'servo-sumo-robot', version: 1, name: 'Traveller', design, brain: { ...brain, theta } };
    const front = (type: string) => ({ ...robot, design: { root: { type: 'core', size: 'm', slots: { front: { type, size: 'm' } } } } });
    expect(importRobot(JSON.stringify(robot)).brain!.theta).toEqual(theta);
    for (const [bad, why] of [
      [{ ...robot, brain: { ...brain, theta: theta.slice(1) } }, /wrong length/],
      [{ ...robot, brain: { ...brain, theta: theta.map((x, i) => (i ? x : null)) } }, /invalid numbers/],
      [front('constructor'), /does not know/],
      [front('core'), /can't go in/],
    ] as [unknown, RegExp][]) expect(() => importRobot(JSON.stringify(bad))).toThrow(why);
    expect(() => importRobot('nonsense')).toThrow(/not a robot file/);
  });
  it('refuses too many motors', () => {
    expect(() => importRobot(file(loaded(21, { type: 'leg', size: 's' })))).toThrow(/42 motors/);
  });
  it('takes an unfinished robot without motors', () => {
    expect(importRobot(file({ root: { type: 'core', size: 'm' } })).name).toBe('Big');
  });
});
