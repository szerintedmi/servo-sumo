import { describe, expect, it } from 'vitest';
import { BRAINS, brainKind, storedNet } from '../src/core/brains.ts';
import { RULES } from '../src/core/rules.ts';
import { netFault } from '../src/store/transfer.ts';

describe('brain kinds', () => {
  it('are told by the shape, and no shape means standard', () => {
    expect(brainKind()).toBe('standard'); expect(brainKind(null)).toBe('standard');
    expect(brainKind({ hidden: [16], activation: 'tanh', memory: 0 })).toBe('standard');
    expect(brainKind({ hidden: [32, 32], activation: 'tanh', memory: 0 })).toBe('big');
    for (const other of [{ activation: 'relu' as const }, { memory: 1 }, { hidden: [32] }, { hidden: [] }]) expect(brainKind({ ...BRAINS.big, ...other })).toBe('custom');
  });
  it('store nothing for the standard one, as brains always have', () => {
    expect(storedNet(BRAINS.standard)).toBeUndefined();
    expect(storedNet(BRAINS.big)).toEqual(BRAINS.big);
  });
  it('fit on every robot, unlike some custom ones', () => {
    for (const net of Object.values(BRAINS)) expect(netFault(net, RULES.maxMotors)).toBeNull();
    expect(netFault({ hidden: [128, 128], activation: 'tanh', memory: 0 }, 4)).toMatch(/22305 weights, the limit is 10000/);
    expect(netFault({ hidden: [8, 8, 8, 8], activation: 'tanh', memory: 0 }, 4)).toMatch(/at most 3 layers/);
  });
});
