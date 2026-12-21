import { describe, expect, it } from 'vitest';
import { expectedScore, updateElo } from '../src/core/elo.ts';

const r = (elo: number, matches = 50) => ({ elo, matches });

describe('elo', () => {
  it('has symmetric expected scores', () => {
    expect(expectedScore(1000, 1000)).toBe(0.5);
    expect(expectedScore(1200, 900) + expectedScore(900, 1200)).toBeCloseTo(1, 12);
    expect(expectedScore(1200, 900)).toBeGreaterThan(0.5);
  });

  it('raises the winner and lowers the loser, for either side', () => {
    const [a, b] = updateElo(r(1000), r(1000), 1);
    expect(a).toBeGreaterThan(1000);
    expect(b).toBeLessThan(1000);
    const [c, d] = updateElo(r(1000), r(1000), 0);
    expect(c).toBeLessThan(1000);
    expect(d).toBeGreaterThan(1000);
  });

  it('rewards an upset more than an expected win', () => {
    const upset = updateElo(r(900), r(1200), 1)[0] - 900;
    const expected = updateElo(r(1200), r(900), 1)[0] - 1200;
    expect(upset).toBeGreaterThan(expected);
  });

  it('changes nothing on a draw between equals', () => {
    expect(updateElo(r(1100), r(1100), 0.5)).toEqual([1100, 1100]);
  });

  it('is zero-sum for established robots', () => {
    for (const score of [0, 0.5, 1]) {
      const [a, b] = updateElo(r(1250), r(980), score);
      expect(a + b).toBeCloseTo(2230, 9);
    }
  });
});
